# ACCSYS 備份與還原

## 現況與目標

| 項目 | 目前已提供 | 目標（需公司確認） |
|---|---|---|
| 資料庫 | 每日 logical dump（`pg_dump -Fc`，單一一致快照） | 基礎備份 + WAL 歸檔（PITR），RPO ≤ 15 分鐘 |
| 附件 | 每日補存新增檔案，每檔一份 | 與 DB 相同 RPO |
| 檢查 | SHA256SUMS；還原演練腳本核對 DB 與附件 | 每季異機還原 |
| 異機保存 | 需由主機管理員設定（下方範例） | 至少一份不與主機共用故障點或刪除權限 |

**目前 RPO 約 24 小時**（最近一次每日備份）。WAL／PITR 尚未實作：計畫採 pgBackRest，需在目標主機與儲存設備上驗證後再啟用，不自製備份框架。RTO 目標 4 小時需以實際演練時間確認。

## 備份組內容（預設強制 `age` 加密與異地同步，R-05）

`deploy/backup/backup.sh`（由 `backup` 一次性服務執行，`accsys_backup` 唯讀帳號，正式環境預設 `BACKUP_REQUIRE_ENCRYPTION=true`、`BACKUP_REQUIRE_OFFSITE=true`）在 `ACCSYS_BACKUP_DIR` 建立：

```
20261215T204650Z/          每天一組，保留 BACKUP_KEEP_DAYS 天
  accsys.dump.age          以 BACKUP_AGE_RECIPIENT 公鑰加密之 pg_dump custom format（私鑰離線保管）
  ENCRYPTION_META          加密演算法與時間戳（algorithm=age-v1）
  SHA256SUMS               密文與 ENCRYPTION_META 雜湊清單
attachments/<路徑>.age      每個附件只存一份，每天只補新增的檔案
```

- 容量：約為附件總量的一倍，加上 14 份資料庫備份（2026-12 實測約 200 MB + 14 × 5 MB）。
- 附件存檔後不會改寫，所以一份就能配合任何一天的資料庫備份。系統內刪除的附件，備份仍保留 `BACKUP_KEEP_DAYS` 天。
- 先 dump 再處理附件，明文暫存檔加密後立即刪除，備份目錄**只存放 `.age` 加密檔**。
- 資料庫備份寫到 `.partial-*` 暫存目錄，完成才原子改名，接著同步至 `BACKUP_OFFSITE_TARGET`／`BACKUP_OFFSITE_CMD`；失敗時 exit code 非 0，舊備份不會被清除。
- 備份位置剩餘空間低於 2 GB 時停止並回報錯誤，不會把硬碟塞滿。附件資料夾是空的但已有舊副本時也會停止。
- 保留 `BACKUP_KEEP_DAYS`（預設 14，至少 1）天，本機與第二份目錄相同；雲端目的地由其自身的保存規則處理。
- 2026-12-31 以前的舊備份組另含 `attachments.tar.age`，還原演練腳本仍可讀取。
- 不含：機密檔、TLS 私鑰、`accsys.env`。這些由管理員另外保管（加密），還原時需要。

手動執行：`systemctl start accsys-backup.service` 或 `$DC run --rm backup`。

## 更換加密金鑰

附件只存一份，舊副本不會自動改用新金鑰，因此換金鑰時要重做整套備份：

1. 在主機以外的電腦用 `age-keygen` 產生金鑰對，私鑰存進公司密碼管理工具，**不要**放到 ACCSYS 主機或 Git。
2. 把 `accsys.env` 的 `BACKUP_AGE_RECIPIENT` 改成新公鑰。
3. 將 `ACCSYS_BACKUP_DIR` 與第二份目錄的全部內容移到別處（舊私鑰仍可開啟），再執行 `systemctl start accsys-backup.service`。
4. 以新私鑰跑一次還原演練，通過後才刪除舊備份。

## 異機保存

正式站目前的第二份放在同一台主機的系統碟（`ACCSYS_OFFSITE_BACKUP_DIR=/var/backups/accsys`），可防資料碟損壞，但防不了整台主機或整個 GCP 專案遺失。

本機 `backup` 目錄與 DB 在同一台主機，**不算**備份完成。每次備份後複製到公司 NAS／備份主機，例如 `/etc/accsys/offhost-copy.sh`（在 `accsys-backup.service` 取消 `ExecStartPost` 註解）：

```bash
#!/bin/sh
set -eu
latest=$(ls -d /srv/accsys/backup/20*Z | tail -1)
# 專用 SSH key，對端限制為只能寫入此目錄（例如 rrsync），本機無法刪除對端舊備份
rsync -a --chmod=go= -e "ssh -i /etc/accsys/offhost_ed25519" "$latest" /srv/accsys/backup/attachments backup@nas.internal:accsys/
```

- 對端保留天數與不可變（immutable／snapshot）設定由 NAS 管理員負責。
- 若異機儲存未加密，先以 `age`／`gpg` 加密再傳送；解密金鑰不放在 ACCSYS 主機。

## 還原演練（每季，必做）

在**另一台**主機或至少不影響正式容器的環境：

```bash
deploy/backup/restore-drill.sh /path/to/20261013T023000Z
```

腳本在無網路的拋棄式 PostgreSQL 容器中：

1. 驗證 `SHA256SUMS`。
2. 建立角色 → `pg_restore --exit-on-error` → 重新套用 `db/roles.sql`。
3. 確認 `accsys_app` 可讀業務表、不可刪除 `audit_events`（append-only trigger 仍在）。
4. 解開附件（備份組旁的 `attachments/`，搬移備份組時要一起帶走），逐筆核對可下載附件（`clean`／`unscanned`）的檔案存在且 sha256 相符。
5. 輸出 migrations、員工、附件、audit 筆數與最新 audit 時間，結束後刪除容器。

任何一步失敗 exit code 非 0。演練結果（日期、備份組、耗時、輸出）記入公司維運紀錄。

完整災難復原演練（每年至少一次，或換主機前）：在乾淨 VM 依 deployment.md 安裝 → 還原 DB 與附件 → 放回機密與憑證 → 以測試帳號登入並完成一筆測試簽核。這才算驗證 RTO。

## 正式還原（災難時）

1. 宣告維護、停止寫入：`$DC stop app`（proxy 會回 502）。
2. 保留現場：先對現有 pgdata／attachments 做一份副本（若磁碟仍可讀），不要直接覆蓋。
3. 選定備份組並先跑 `restore-drill.sh` 確認可用。
4. 建新的空資料目錄（例如 `/srv/accsys-restore/pgdata`，70:70 0700）與附件目錄，在 `accsys.env` 指向新路徑，`$DC up -d db`。
5. 還原：
   ```bash
   $DC exec -T db psql -X -U postgres -d accsys -v ON_ERROR_STOP=1 -c "create role accsys_owner nologin; create role accsys_migrator login; create role accsys_app login; create role accsys_backup login;"
   age -d -i <離線私鑰> 20261013T023000Z/accsys.dump.age | $DC exec -T db pg_restore --exit-on-error -U postgres -d accsys
   $DC exec -T db psql -X -U postgres -d accsys -v ON_ERROR_STOP=1 -f /accsys/roles.sql
   $DC exec db psql -X -U postgres -d accsys          # \password 三個角色（與機密檔一致）
   (cd attachments && find . -type f -name '*.age') | while IFS= read -r f; do
     mkdir -p "/srv/accsys-restore/attachments/$(dirname "$f")"
     age -d -i <離線私鑰> -o "/srv/accsys-restore/attachments/${f%.age}" "attachments/$f"
   done
   chown -R 10001:10001 /srv/accsys-restore/attachments
   ```
6. `$DC run --rm migrate`（若備份來自較舊版本）→ `$DC up -d` → 驗收。
7. 通知使用者：備份時間點之後的單據需要重新送出；所有使用者需重新登入（`app_sessions` 會是備份當時的狀態，必要時執行 incident-response.md 的「全部登出」）。

## 已知限制

- 每日 dump 無法滿足 15 分鐘 RPO；PITR 啟用前，最多損失約一天的資料。
- 兩次備份之間新增又刪除的附件不會進入備份；演練腳本會列出 `MISSING`。
- 備份不含機密與憑證；遺失機密檔時需重新產生並更新 DB 角色密碼與 Google OAuth client secret。

## 還原演練紀錄（R-05）

- **2026-12-16（備份組 `20261215T204650Z`，`age-v1` 加密）**：
  - 指令：`BACKUP_AGE_KEY_FILE=<離線私鑰> sh deploy/backup/restore-drill.sh /backup/20261215T204650Z`
  - 驗證結果：
    - `SHA256SUMS`：`accsys.dump.age: OK`、`attachments.tar.age: OK`、`ENCRYPTION_META: OK`（目錄無任何未加密 `.dump`／`.tar`，且已完整同步至異地備份目錄）
    - 無網路隔離容器（`--network none`）解密與 `pg_restore`：57 項 migrations、288 筆員工、1,257 筆 `audit_events` 全數還原成功
    - 最小權限與不可竄改驗證：`accsys_app` 讀取業務表通過，嘗試 `DELETE FROM audit_events` 遭 append-only trigger 攔截通過
    - 附件完整性核對：`missing: 0, checksum mismatch: 0`，結論 `restore drill ok`。
- **2026-12-31（備份組 `20261231T030244Z`，更換金鑰後首份）**：在主機以外的電腦以新私鑰執行，61 項 migrations、45 筆員工、24 筆可下載附件，`missing: 0, checksum mismatch: 0`，耗時 32 秒，結論 `restore drill ok`。
