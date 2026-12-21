import { redirect } from 'next/navigation';
import { pageCtx } from '@/lib/current';

export default async function Home() {
  const ctx = await pageCtx();
  redirect(ctx.kind === 'DRIVER' ? '/driver' : '/dashboard');
}
