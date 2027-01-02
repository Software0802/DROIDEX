import { z } from 'zod';

export const INVITE_LIFETIME = 10 * 60_000;
const key = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const computerAddress = z.object({
  pin: key,
  node: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
  address: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,252}$/i),
  port: z.number().int().min(1).max(65_535),
  name: z.string().min(1).max(80),
});

const inviteSchema = computerAddress.extend({ token: key });
export type ComputerAddress = z.infer<typeof computerAddress>;
export type ComputerInvite = z.infer<typeof inviteSchema>;

export function makeInvite(invite: ComputerInvite): string {
  const { port, ...rest } = invite;
  const parameters = new URLSearchParams({ ...rest, port: String(port) });
  return `droidex://remote/pair?${parameters}`;
}

export function readInvite(value: string): ComputerInvite {
  const failure = new Error('Paste a DROIDEX invitation from your Windows computer.');
  if (value.length > 1200) throw failure;
  const parsed = URL.parse(value.trim());
  if (
    parsed?.protocol !== 'droidex:' ||
    parsed.host !== 'remote' ||
    parsed.pathname !== '/pair' ||
    parsed.username ||
    parsed.password ||
    parsed.hash
  )
    throw failure;
  const entries = Object.fromEntries(parsed.searchParams);
  const invite = inviteSchema.safeParse({ ...entries, port: Number(entries.port) });
  if (!invite.success) throw failure;
  return invite.data;
}
