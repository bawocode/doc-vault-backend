import { Body, Controller, Get, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { eq, notInArray, sql } from 'drizzle-orm';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import { AppError } from '../common/error-envelope.filter.js';
import { DbService, type Tx } from '../db/db.service.js';
import { authIdentities, documents, researchNotes, users } from '../db/schema/index.js';
import { mergeSettings } from './settings.js';
import { MeDto, UpdateMeDto } from './users.dto.js';

@ApiTags('account')
@ApiBearerAuth()
@Controller('v1/me')
export class UsersController {
  constructor(private readonly db: DbService) {}

  @Get()
  @ApiOkResponse({ type: MeDto })
  me(@CurrentUser() user: AuthUser): Promise<MeDto> {
    return this.db.withUserTx(user.id, (tx) => loadMe(tx, user.id));
  }

  @Patch()
  @ApiOkResponse({ type: MeDto })
  update(@CurrentUser() user: AuthUser, @Body() body: UpdateMeDto): Promise<MeDto> {
    return this.db.withUserTx(user.id, async (tx) => {
      const current = await loadMe(tx, user.id);
      const changes = {
        ...(body.displayName !== undefined ? { displayName: body.displayName.trim() || null } : {}),
        ...(body.settings ? { settings: mergeSettings(current.settings, body.settings) } : {}),
      };
      if (Object.keys(changes).length === 0) return current;
      await tx.update(users).set(changes).where(eq(users.id, user.id));
      return loadMe(tx, user.id);
    });
  }
}

async function loadMe(tx: Tx, userId: string): Promise<MeDto> {
  const [u] = await tx.select().from(users).where(eq(users.id, userId));
  // A valid token for a deleted account: treat as signed out.
  if (!u) throw new AppError(401, 'UNAUTHENTICATED', 'Please sign in again.');
  const identities = await tx
    .select({ provider: authIdentities.provider })
    .from(authIdentities)
    .where(eq(authIdentities.userId, userId));
  // Documents in the library (RLS scopes this to the user); uploads in flight and deletions don't count.
  const [docs] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(documents)
    .where(notInArray(documents.status, ['uploading', 'deleting']));
  const [notes] = await tx.select({ n: sql<number>`count(*)::int` }).from(researchNotes);
  return {
    id: u.id,
    email: u.email,
    displayName: u.displayName,
    plan: u.plan,
    storageUsedBytes: u.storageUsedBytes,
    storageQuotaBytes: u.storageQuotaBytes,
    documentCount: docs?.n ?? 0,
    researchNoteCount: notes?.n ?? 0,
    signInMethods: [...new Set(identities.map((i) => i.provider))],
    settings: u.settings ?? {},
  };
}
