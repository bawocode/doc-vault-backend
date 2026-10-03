import { generateSigningJwk } from './token.service.js';

/** Prints a JWT_PRIVATE_KEYS value and its kid. Store the output in the secret manager, never in git. */
const kid = `k-${new Date().toISOString().slice(0, 10)}`;
const jwk = await generateSigningJwk(kid);
process.stdout.write(`JWT_ACTIVE_KID=${kid}\nJWT_PRIVATE_KEYS='${JSON.stringify([jwk])}'\n`);
