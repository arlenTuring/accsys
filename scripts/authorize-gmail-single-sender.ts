/**
 * R-06: One-time loopback OAuth 2.0 helper to authorize ONLY the dedicated
 * ACCSYS notification mailbox (e.g. turing-drive_mis@turing-drive.com or
 * no-reply@turing-drive.com) with `https://www.googleapis.com/auth/gmail.send`.
 *
 * Replaces Google Workspace Domain-Wide Delegation so that even if a token
 * were exposed, Google OAuth itself prevents sending as any other employee.
 *
 * Usage:
 *   GMAIL_SENDER_OAUTH_CLIENT_ID=... GMAIL_SENDER_OAUTH_CLIENT_SECRET=... \
 *     npx tsx scripts/authorize-gmail-single-sender.ts
 */
import http from 'node:http';
import { OAuth2Client } from 'google-auth-library';
import { DEFAULT_DELEGATED_SENDER, GMAIL_SEND_SCOPE } from '../src/lib/email/config';

const PORT = Number(process.env.OAUTH_LOOPBACK_PORT || 53682);
const REDIRECT_URI = `http://127.0.0.1:${PORT}/oauth2callback`;

async function main() {
  const clientId =
    process.env.GMAIL_SENDER_OAUTH_CLIENT_ID?.trim() || process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret =
    process.env.GMAIL_SENDER_OAUTH_CLIENT_SECRET?.trim() || process.env.GOOGLE_CLIENT_SECRET?.trim();
  const senderHint =
    process.env.GMAIL_DELEGATED_USER?.trim().toLowerCase() || DEFAULT_DELEGATED_SENDER;

  if (!clientId || !clientSecret) {
    console.error(
      'Missing GMAIL_SENDER_OAUTH_CLIENT_ID / GMAIL_SENDER_OAUTH_CLIENT_SECRET (Desktop OAuth client credentials).',
    );
    process.exit(1);
  }

  const client = new OAuth2Client(clientId, clientSecret, REDIRECT_URI);
  const authUrl = client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    login_hint: senderHint,
    scope: [GMAIL_SEND_SCOPE],
  });

  console.log('1) 請使用專用系統寄件信箱登入並完成單一信箱 gmail.send 授權：');
  console.log(`   目標信箱：${senderHint}`);
  console.log(`   授權網址：${authUrl}\n`);

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', REDIRECT_URI);
      const code = reqUrl.searchParams.get('code');
      if (!code) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('缺少 OAuth code');
        return;
      }
      const { tokens } = await client.getToken(code);
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('ACCSYS 專用寄件信箱 OAuth 授權成功，請回到終端機複製 Docker Secret 設定。');

      console.log('\n2) 已取得單一信箱專屬 Refresh Token（僅具 gmail.send 權限，無需全網域委派）：');
      console.log('   請寫入正式主機 Docker Secret（0400, uid 10001）：');
      console.log(
        `   printf '%s' '${tokens.refresh_token ?? '<no-refresh-token-returned>'}' | sudo install -m 0400 -o 10001 -g 10001 /dev/stdin /etc/accsys/secrets/gmail_sender_oauth_refresh_token`,
      );
      console.log(
        '\n3) 驗證寄信正常後，請至 Google Workspace Admin Console -> 安全性 -> API 控制項 -> 全網域委派，移除舊 Service Account 委派並在 GCP IAM 停用舊金鑰。',
      );
    } catch (err) {
      console.error('OAuth token exchange failed:', err);
    } finally {
      server.close(() => process.exit(0));
    }
  });

  server.listen(PORT, '127.0.0.1');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  void main();
}
