import { exportPKCS8, generateKeyPair, decodeJwt } from 'jose';
import { FcmPushSender, NotifyCopy } from './push.js';

describe('notification copy (OQ-15)', () => {
  it('names one document, lists a few, or hides titles when asked', () => {
    expect(NotifyCopy.documentsReady(['Lease Agreement'], true)).toEqual({
      title: '“Lease Agreement” is ready',
      body: 'Summary, key points and tags are ready to read.',
    });
    expect(NotifyCopy.documentsReady(['A', 'B', 'C', 'D', 'E'], true)).toEqual({
      title: '5 documents are ready',
      body: 'A, B, C and 2 more',
    });
    expect(NotifyCopy.documentsReady(['Secret medical letter'], false)).toEqual({
      title: '1 document is ready',
      body: 'Open DocVault to see them.',
    });
    expect(NotifyCopy.documentsReady(['x'.repeat(100)], true).title.length).toBeLessThan(70);
  });
});

describe('FcmPushSender', () => {
  async function account() {
    const { privateKey } = await generateKeyPair('RS256', { extractable: true });
    return JSON.stringify({
      project_id: 'dv-test',
      client_email: 'push@dv-test.iam.gserviceaccount.com',
      private_key: await exportPKCS8(privateKey),
      token_uri: 'https://oauth.test/token',
    });
  }

  it('signs a service-account assertion once, then sends with the cached access token', async () => {
    const calls: { url: string; body: string; auth?: string }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({
        url,
        body: init.body instanceof URLSearchParams ? init.body.toString() : (init.body as string),
        auth: (init.headers as Record<string, string>).authorization,
      });
      if (url === 'https://oauth.test/token')
        return Response.json({ access_token: 'ya29.test', expires_in: 3600 });
      return Response.json({ name: 'projects/dv-test/messages/1' });
    }) as unknown as typeof fetch;
    const sender = new FcmPushSender(await account(), fake);
    const msg = { title: 't', body: 'b', data: { kind: 'documents_ready' } };
    expect(await sender.send('tok-1', 'android', msg)).toBe('sent');
    expect(await sender.send('tok-2', 'ios', msg)).toBe('sent');
    expect(calls.map((c) => c.url)).toEqual([
      'https://oauth.test/token',
      'https://fcm.googleapis.com/v1/projects/dv-test/messages:send',
      'https://fcm.googleapis.com/v1/projects/dv-test/messages:send',
    ]);
    const assertion = new URLSearchParams(calls[0]!.body).get('assertion')!;
    expect(decodeJwt(assertion)).toMatchObject({
      iss: 'push@dv-test.iam.gserviceaccount.com',
      aud: 'https://oauth.test/token',
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
    });
    expect(calls[1]!.auth).toBe('Bearer ya29.test');
    const android = JSON.parse(calls[1]!.body).message;
    expect(android).toMatchObject({
      token: 'tok-1',
      notification: { title: 't', body: 'b' },
      android: { notification: { channel_id: 'documents' } },
    });
    expect(JSON.parse(calls[2]!.body).message.apns).toBeDefined();
  });

  it('reports dead tokens and throws on other failures', async () => {
    let status = 404;
    const fake = (async (url: string) =>
      url.endsWith('/token')
        ? Response.json({ access_token: 'a', expires_in: 3600 })
        : status === 404
          ? Response.json(
              { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } },
              { status },
            )
          : Response.json({ error: { status: 'UNAVAILABLE' } }, { status })) as unknown as typeof fetch;
    const sender = new FcmPushSender(await account(), fake);
    expect(await sender.send('dead', 'android', { title: 't', body: 'b', data: {} })).toBe('invalid_token');
    status = 503;
    await expect(sender.send('x', 'android', { title: 't', body: 'b', data: {} })).rejects.toThrow(
      'push provider returned 503',
    );
  });
});
