import { NextResponse, type NextRequest } from 'next/server';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { quickSearchDocuments } from '@/lib/case-tracking/quick-search';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const headers = { 'Cache-Control': 'private, no-store' };
  const employee = await getCurrentEmployee();
  if (!employee) return NextResponse.json({ error: 'unauthenticated' }, { status: 401, headers });
  const query = (request.nextUrl.searchParams.get('q') ?? '').trim().slice(0, 100);
  return NextResponse.json(await quickSearchDocuments(employee, query), { headers });
}
