import { getIronSession, type SessionOptions } from 'iron-session';
import { cookies } from 'next/headers';

export type SessionData = { uid?: number; sv?: number };

export function sessionOptions(): SessionOptions {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error('SESSION_SECRET must be set (32+ chars). See .env.example');
  return {
    password: secret,
    cookieName: 'masar_session',
    ttl: 60 * 60 * 12,
    cookieOptions: { httpOnly: true, sameSite: 'strict', secure: process.env.COOKIE_SECURE === 'true', path: '/' },
  };
}
export async function getSession() {
  return getIronSession<SessionData>(await cookies(), sessionOptions());
}
