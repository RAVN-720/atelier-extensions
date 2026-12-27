# Atelier 工作目錄快取回收

## 1.13.13 Orphaned registrations outside worktree roots

A Git registration marked prunable can point at a directory that still exists but has no `.git`, for example a checkout under `/tmp` that the system partly swept. Discovery now treats that directory like an orphaned child of a worktree root: it leaves the files untouched, protects overlapping and same-name checkouts, and records an `orphaned-checkout` exclusion. The scan stays complete, so the rest of the host's caches remain eligible. A registration whose directory still has a `.git` entry, or whose target cannot be verified, still blocks the scan.

## 1.13.3 Worktree discovery

A directory under a worktree root can still hold source after its `.git` file disappears. Discovery keeps the directory and any Git registration, including one marked prunable. It also protects overlapping checkouts and same-name peers in the project. Independent checkouts remain eligible for ordinary and pressure cleanup. An unknown registration target or an unverified alias still blocks the scan.

## 1.13.2 Pressure target follows the cleanup start line

Pressure cleanup now frees toward the host's cleanup start line instead of the yellow disk warning. The target is the `targetFreeBytes` the host passes to `run()` (sent to the child as `--target-free-bytes`); without it the extension uses `max(45 GiB, 25% of capacity)`, the same start line as `atelier-disk-cleanup` 1.4. Reports record it as `thresholdBytes`. Whole-checkout removal under pressure still requires at most 10% free.

## 1.13.1 磁碟不足時會回收什麼

**每批最多八項。磁碟仍不足時，掃描器會繼續檢查下一批本機快取。** 優先檢查根目錄的 `.venv` 和 `node_modules`，讓大量零散的 Python 快取不會占滿第一批。整個工作目錄和 webpack 編譯目錄仍限首批。掃描器在達標、候選用盡、超時或無法確認主機安全時停止。

- Git 新增了可雙向核對的工作目錄，或同時移除了登記與目錄時，保留同名、路徑重疊和共用成員的群組。登記改指別處時保留受影響的儲存庫，無法辨認位置就停止整輪。
- 大型快取刪除超過 30 秒時，重新檢查程序及剩餘檔案。目錄有人使用或檔案有變動就停止該項。單一快取刪除失敗時，其他獨立群組可繼續，這輪仍記為未完成。
- 程序掃描拋錯或任務資料讀取暫時失敗時，在原期限內重試一次。無法取得有效資料就停止。仍有執行中的紀錄或明確使用證據時，即使工作目錄閒置超過一天也會保留快取。

## 1.13.0 Task end, idle budget and exact ownership

Task-end and idle-budget checks precede cache cleanup. An unfinished run blocks cleanup even when the inferred ownership expires.

**Ownership.** The owner task comes, in order, from:
1. the checkout's marker `<git common dir>/worktrees/<name>/atelier-task` (one task id per line);
2. a direct binding in the coordinator snapshot;
3. live processes whose cwd is inside the checkout and whose environment has `ATELIER_TASK_ID`. On the first such sighting, a real run writes the marker. An id the snapshot does not know counts as an open task.
4. Run windows, as a last resort for checkouts with no marker. They protect a checkout for at most 2 days after its last modification. The report marks such a checkout `expired: "run-window"` and lists the former candidates in `candidateTaskIds`.

**Task end.** A checkout is removed whole when all of these hold:
- every exact owner (marker, binding or process) has finished or been cancelled;
- at least 5 minutes have passed since the task ended;
- no process runs inside the checkout.

Uncommitted and untracked (not ignored) files are first saved as one commit on `refs/atelier/archive/<taskId>/<worktree-name>`. A temporary index is used, so the user's index, stash and branches are untouched. The commit message names the base HEAD. A detached HEAD is also kept on `<ref>-head`. The branch stays, then `git worktree remove --force` runs. To restore:

```sh
git worktree add <path> <branch>
git -C <path> checkout refs/atelier/archive/<taskId>/<name> -- .
```

**Budget.** Each repository keeps at most `maxIdleWorktrees` idle checkouts (default 20). Checkouts with an open owner are not counted. Above the limit, the least recently used finished or unowned checkouts go first, under the same rules. A checkout needs at least 1 hour of quiet to count as a victim. Set the limit in the profile package: `{"maxIdleWorktrees": 30}` under `atelier-worktree-caches`.

**Never removed.** A checkout always stays if it has any of:
- a live process inside;
- an `outputs` directory (untracked or ignored);
- a secret, key or archive;
- a `.env*` that is not a copy;
- a nested repository;
- a merge, rebase, cherry-pick, revert or bisect in progress;
- `refs/worktree`, `refs/bisect` or `refs/rewritten`;
- a lock;
- an uncertain sibling group.

The report gives the reason in `retire`.

**`.env` copies.** A `.env*` file is not protected content if it is a symlink, or if its bytes equal one of these:
- the file named in `<git admin dir>/atelier-env-source`;
- the main checkout's file with the same name.

一般清理優先檢查 .next。磁碟不足時，根目錄的相依套件要通過重建驗證與最新的任務歸屬檢查。

**Reports.** A pass that deleted and planned nothing reports `status: "checked"` instead of `"pruned"`. A record whose caches all stayed says `caches-kept` or `no-caches` instead of `idle`. `domains["worktree-removal"].retire` counts task-end and budget decisions, including `budget[repo]`. Once a day, `history.jsonl` gets a `worktree-ledger` line with bytes per category:
- `caches[repo]`: cache bytes per repository;
- `worktrees[repo]`: `{count, bytes}` of whole checkouts per repository;
- `roots[root]`: bytes under each worktree root.

**Off switch.** Create `artifact-retention/worktree-retire.disabled` to stop task-end and budget removal. Cache rules keep running.

## 1.12.1 磁碟不足時會回收什麼（1.13.2 已改為 45 GiB 或 25%）

**主機可用量低於 30 GiB 或總容量的 15% 時，三種自動掃描都會檢查可重建的快取。** 以兩者較高者為準。例如 460 GiB 的磁碟剩 57.6 GiB 就會檢查，達 69 GiB 即停止。每輪依資料目錄所在磁碟的實際位元組計算。一般回收已解除壓力、容量不可靠或跨磁碟時，會停止提前回收。

| 入口 | 有協調端任務快照時的壓力檢查 |
| --- | --- |
| 磁碟檢查（`disk-check`）、每日一般回收（`daily`） | 實跑時在一般回收後檢查。兩者的模擬執行都略過。 |
| 結案掃描（`completed`） | 啟動、每日結案查核與任務結束通知都走這個入口。先核對兩份任務資料，再為保留目錄的快取另取新快照。無候選就省略最後一次讀取。 |
| 主機預覽、結案預覽 | 分別預覽磁碟檢查、結案掃描。保留檔案、報告與成功時間。 |
| 主機手動實跑、獨立 CLI、舊 SQL | 沿用一般行為。壓力檢查記為 `caller-excluded`。模擬容量不會觸發清理。 |

**任一持有人仍在執行任務，就保留工作目錄、Git 狀態、追蹤檔與未提交內容。** 只有直接登記（任務自己的執行建立或使用了這個路徑）才算該任務的目錄，`owner` 為 `active` 並列出 `activeTaskIds`。執行時段推定不指定持有人：建立時間落在某個未結束任務的執行時段內，目錄記為 `owner: unattributed`、`reason: unattributed`，`taskIds` 為空，`candidateTaskIds` 只列仍在進行的任務；時段內的任務全都結束，才記為 `finished`。Atelier 核心把同一路徑的所有任務合成一列送出，這一列只說「其中有任務未結束」。這一列沒有逐任務證據（`activeTaskIds`、`unclearTaskIds` 或 `inUseTaskIds`）時，不論列了幾個任務，都不算成進行中：目錄同樣記為 `unattributed`，`candidateTaskIds` 列出這些任務。核心會因已結案任務殘留的執行紀錄把整列標為未結束，所以單一任務也一樣。有明確的 `activeTaskIds` 才記為 `active`。有逐任務狀態時（舊版資料庫），任務已完成或取消、卻還留著未結束的執行紀錄，以結案為準，記為 `owner: finished`、`reason: task-in-use`，`inUseTaskIds` 列出這些任務；目錄照樣保留。只有未結案但沒有執行中紀錄或使用證據的任務，才適用以下規則。磁碟檢查或每日回收遇到磁碟不足：同組只有這一個目錄，且目錄與快取都閒置滿 24 小時，就只回收根層 `.venv`、`node_modules` 與各層 `__pycache__`。報告記 `dormant: true`，未刪時 `reason` 維持 `task-active` 或 `unattributed`，刪除後為 `pressure`。結案掃描不做這項回收。

閒置從最後一次結案、來源或 Git 活動、快取內容及中繼資料變更中最晚的時間起算。下列門檻適用於根層 `.venv`、`node_modules` 及各層 `__pycache__`。

| 歸屬 | 至少閒置 |
| --- | --- |
| 直接登記且已結束 | 12 小時。超過一天仍可單獨檢查快取。 |
| 單一推定且已結束 | 24 小時 |
| 多個重疊執行紀錄均已結束、或兩次盤點均確認無主 | 48 小時。單憑查無持有人不足以認定無主。 |
| 任務進行中或無法歸屬（同組僅此目錄，磁碟不足時） | 24 小時，只回收快取 |

每項須有完整任務證據、乾淨的 Git 狀態和可驗證的重建來源。會保留使用中、鎖定、含巢狀儲存庫或同組有風險的目錄。追蹤檔、未忽略的檔案、未提交工作、額外內容、憑證、金鑰、備份、對話、帳號、模擬器資料及輸出都受保護。快取根目錄是連結時，保留連結與目的地。`.venv` 須由 uv 建立：每個套件檔案符合 RECORD 的雜湊與大小，只有專案本身可用可編輯模式安裝並指向這個工作目錄，編譯檔由信任安裝位置（uv 的 Python 目錄、Homebrew Cellar、python.org Framework、Xcode 與 Command Line Tools、`/usr/bin`）內的解譯器重編，整份檔案逐位元比對，檔尾多出資料也算不符。環境的 `bin/python` 指向這些位置以外（例如另一個工作目錄）時不執行，保留快取。pytest 與 beartype 改寫過的編譯檔不使用工作目錄內的套件重產：環境裡的版本號決定要用哪一版，再由信任位置的 uv 從 PyPI 安裝同一版本的官方 wheel，放到資料目錄的 `artifact-retention/hook-verifiers/<Python 版本>/<套件>-<版本>`。每次使用前都依 RECORD 重核每個檔案的雜湊與大小，並確認沒有多出的檔案；不符就刪掉重裝。重產在無網路、不可寫檔的沙盒內進行，且只載入這份安裝。預覽也會安裝。找不到該版本、安裝失敗或核對不符時保留快取，記為 `verifier-unavailable`。刪除前重查程序、歸屬、檔案、政策與容量。

整個工作目錄的提前移除仍限可用空間 **不高於 10%** 的磁碟檢查及其預覽。每日與結案掃描新增的權限只及快取。一般整目錄回收仍須閒置滿七天並證明可由 Git 復原。結案掃描另依下方的結案規則判定。

## 安裝與獨立預覽

This local extension supplies the bounded worktree cleanup runner for Atelier Extension SDK 1.18 and later in the 1.x series. Enable it on the host that runs cleanup to provide the daily job and private `diskCleanup.pruneWorktreeCaches` RPC. Current cores provide a fresh ownership snapshot through `host.worktreeOwners()`. On worker hosts, the snapshot comes from the coordinator and the worker never reads its local database for ownership. The extension expands `~/` paths using the worker's home, merges co-owners conservatively, and passes a private manifest to the cleanup child through `--owners-file`. A missing snapshot returns `skipped: { 'worktree-caches': 'refs-unavailable' }` without launching a child or advancing the daily marker. The last-run marker, latest report and retention history remain under the host data directory.

The optional host contract is `worktreeOwners(): Promise<{ version: 1, generatedAt: number, repositories: string[], owned: Array<{ path: string, state: 'active' | 'finished', finishedAt: number | null, taskIds: string[] }> } | null>`. `generatedAt` carries the snapshot freshness time; the manifest's `dataDir` matches the child's `--data` argument. The core owns the request lifetime and releases it after reading the snapshot. Each child receives its own private manifest, removed when the child exits or fails.

For older cores without `worktreeOwners`, the extension sends a private `--owners-request` instead. `bin/worktree-owners.mjs` retains the legacy SQL fallback: the standalone child reads the file-backed host database through a read-only `node:sqlite` connection and one transaction, including historical ownership outputs, task completion times and active visits. Both paths use `manifestFromOwners` for worker-local path normalization and co-owner merging.

Worktrees under the home checkout, the stable checkout, the data directory, `~/Documents/Codex` and `~/Library` are never touched. A profile package can name more such directories for `atelier-worktree-caches`: `{"excludedRoots": ["~/<dir>", "/absolute/dir"]}`. The daemon reads it on each run and writes the roots into the ownership manifest as `extraExcludedRoots`.

Both daemon and standalone cleanup acquire a separate SQLite transaction lock before inspecting worktrees and hold it through report writing. Concurrent callers skip with `cleanup-busy`; process exit releases the lock, including after an interruption. Leave `artifact-retention/worktree-caches.lock.sqlite` in place even after a crash so every caller locks the same file. Dry runs may create this private lock file but write no reports. Invalid ownership fails closed; a missing ownership database also fails closed on the legacy `--owners-request` path. Incomplete runs do not advance the daily marker. Ownership that expires during inspection stops further deletion.

The CLI runs independently with a valid ownership manifest. After linking the npm command, use:

```sh
atelier-worktree-caches --dry-run --json --owners-file /absolute/path/worktree-owners.json
```

For an extension archive unpacked directly by the daemon installer, run `node <extension-directory>/bin/worktree-caches.mjs` with the same arguments. The optional `--data DIR` defaults to `ATELIER_DATA` or the standard Atelier data directory. Dry runs create no retention report or marker. A preview can fetch remote tracking refs to check ancestry. This standalone command previews ordinary cleanup only.

The CLI includes the same read-only process scan, non-following filesystem removal and retention report helpers used by Atelier's artifact retention. It shares the existing `artifact-retention/disabled` and `artifact-retention/worktree-caches.disabled` files.

Build the bundled entry with `npm run build`. The integration tests use the Atelier checkout's Vitest and isolation harness, with standalone Node 22.13+ for built-in SQLite (Electron omits `node:sqlite`). The service also launches standalone `node` from PATH when hosted by Electron; a missing or unsupported runtime fails closed. Run the integration tests from the `atelier-extensions` repository root:

```sh
ATELIER_CORE_ROOT="$HOME/atelier" node "$HOME/atelier/node_modules/vitest/vitest.mjs" run --config packages/atelier-worktree-caches/vitest.config.mjs
```

## 歷史版本

### 1.7.5 長期閒置的進行中任務（1.9.0 已取消此例外）

任務還沒結束，但工作目錄已閒置滿 48 小時，磁碟不足的檢查會把這個目錄根層的 `node_modules`、`.venv`、`.mypy_cache` 交給提前清理（可用空間 10% 以下）。報告標 `dormant: true`，刪除或預覽後 `reason` 為 `"dormant"`。

- 閒置時間取檔案、Git 活動與共同任務結束時間中最晚的一項。快取本身的檔案修改與變更時間也要滿 48 小時。
- 每個快取都要通過提前清理的完整驗證：能由專案鎖檔重建、不含憑證或其他受保護內容。刪除前重查快取內容、閒置時間和 `worktree-pressure.disabled`，任一改變就保留。
- 只回收快取。工作目錄、Git 狀態與未提交內容都保留，報告記 `removal: "task-active"`。任務恢復後，專案下次安裝或建置會重建快取。
- 只看這個目錄本身。同組其他成員進行中或剛使用不會阻擋。這個目錄有人使用、含巢狀儲存庫、受保護或掃描失敗時，仍會保留。
- 每日排程、主機套用、獨立 CLI、可用空間高於 10%、建立 `worktree-pressure.disabled` 或限快取模式時不刪除，維持 `task-active`。

### 1.7.1 清理期間新增工作目錄（1.13.1 已縮小保留範圍）

同一專案下同名的工作目錄會一起檢查。清理期間若 Git 新增工作目錄，清理程式會保留受影響的群組。若新目錄位於另一個工作目錄內或包含它，也會保留另一個目錄和同組項目。其他群組繼續回收。

- Git 標示可清除的登記，確認目錄已消失後會記入報告並略過。清理清單中已消失的儲存庫也會記錄並略過。這兩項不會讓整次掃描被標為未完成，Git 登記會保留。
- 磁碟空間不足而提前回收時，單一項目檢查失敗會保留該群組，其他群組繼續回收。快取刪除失敗時仍可檢查獨立群組。
- 無法判斷新登記指向哪裡時，整台主機會停止這次清理。

### 1.7.0 磁碟不足時的回收紀錄（1.9.0 已調整快取門檻）

可用空間低於 30 GiB 或總容量的 15% 時，主機會觸發一般回收。清理任務等待帳號或仍在執行時也會回收。完成後等 30 分鐘再跑，重啟後沿用相同紀錄。遇到鎖忙碌時，在下一次五分鐘檢查時重試。提前回收仍需可用空間降至 10% 以下或剛好 10%。

主機停止時會要求整組回收程序結束，三秒後強制終止仍在執行的程序。若主機意外退出，子程序會自行檢查父程序和期限。正常中止會先做完當前項目，在 `history.jsonl` 留下來源（`source`）、中止原因（`stopped`）和已回收的位元組數（`freedBytes`），釋放鎖並保留上一次完整回收時間。遇到強制終止或磁碟已滿時，紀錄可能來不及寫入。

## 如何限制主機只回收快取

**要保留所有工作目錄，請先暫停回收，再設定預覽。** 以下檔案都放在主機資料目錄的 `artifact-retention/`。主機設定優先於下方的一般與提前回收規則。

工作主機預設資料目錄是 `~/.atelier-worker/host-data`。若執行帳號或資料目錄有覆寫，先依執行中主機的設定確認位置。必須使用主機執行帳號。政策由外掛 1.5.1 以上版本的執行檔判讀，單看核心版本無法確認支援。

1. 先確認原有停用狀態。用 `worktree-caches.disabled` 暫停兩種回收，等正在執行的舊版結束。可用 `lsof worktree-caches.lock.sqlite` 在回收目錄查是否仍有使用者，切勿移除鎖檔。保留他人設定的限制。有衝突就維持暫停。
2. 先放空白的 `worktree-caches.policy-required`，再放內容為 `preview` 的 `worktree-caches.policy`。兩者都是目前使用者擁有、權限 0600 的獨立普通檔。更新時在同目錄準備新檔再原子替換。值後可加一個換行。設定遺失但保護檔仍在、格式不明、檔案有連結或讀取失敗，兩種回收都會停用。執行中換檔也會中止該輪。
3. 確認主機已載入支援設定的版本及隨附腳本，再核對並只解除自己建立的暫停檔。用下方協調端的 `dryRun` 呼叫預覽。`preview` 會拒絕實際移除。核對主機紀錄的時間、可用量和規劃數，應有唯一一筆 `dryRun=true`、`cacheOnly=true`、`evidence=complete`，規劃及移除的工作目錄與實刪快取均為零。紀錄包含 `matchedCasePairs` 和最多四個錯誤路徑摘要。證據完整仍可能有已界定範圍的登記問題，須逐筆確認。未能確認就維持預覽。
4. 通過後把政策換成 `cache-only`，保留空白保護檔。等下一次既有喚醒，依同輪紀錄和報表核對結果。兩種模式都禁止規劃或移除整個工作目錄，包括已閒置七天的目錄。若只需暫停提前回收，使用 `worktree-pressure.disabled`。

重新安裝、重建資料目錄或回退前先暫停兩種回收。舊版不認得政策。回退要用更高版號發布修正，確認支援限制並恢復兩個檔案後才能解除暫停。只有在暫停期間另行確認可恢復整個工作目錄移除權限，才可撤除兩個設定檔。兩檔都不存在時主機使用原規則。

### 如何核對安裝與預覽

主線合併後等待下方公開發版流程成功及主機自動更新。解除暫停前，在 `~/.atelier-worker/host/host-agent.log` 找最後一次 `[extensions] loaded atelier-worktree-caches`，確認為預期版本。進入資料目錄的 `extensions/atelier-worktree-caches/`，核對 `package.json` 版本，並將 `shasum -a 256 index.cjs bin/*.mjs` 與對應發版的同名檔比對。應包含入口、worktree-caches、worktree-lock、worktree-owners、webpack-packs 和 retention-primitives。未更新或不符時維持暫停，查主機的更新與載入紀錄。

在協調端先以 `workerHosts.list` 取得目標主機代號。將下例的 `example-worker` 換成該代號，記下請求起訖時間。

```sh
curl -fsS "$ATELIER_URL/call" -H 'content-type: application/json' -H 'x-atelier-agent-run: 1' \
  -d '{"path":"diskCleanup.pruneWorktreeCaches","input":{"workerId":"example-worker","dryRun":true}}'
```

在上述主機日誌篩選這段時間的 `[worktree-caches]`。將回應的 `planned`、`availableBefore`、`availableAfter` 對照日誌的 `plannedCaches` 與 `available` 前後兩值。預覽不另存報表。若 `scan` 有阻擋原因，僅接受事先逐筆界定的 `discovery` 問題。將本機已知錯誤路徑的家目錄前綴換成 `~`，保留大小寫，以 UTF-8、不加換行計算 SHA-256 前 16 個十六進位字元，逐項核對 `errorDigests` 和錯誤總數。超過四筆或缺證據都維持預覽。若出現工作目錄移除計畫，立即暫停兩種回收並查明原因。

可用空間已達 30 GiB 與總容量 15% 兩者較高值，或有已界定的登記問題時，預覽僅能驗證一般回收。無論哪一輪，限快取時下方整個工作目錄移除規則一律不適用。

### 哪些項目可以回收

#### 依任務執行時間判斷歸屬（Run-window ownership）

外掛會替沒有登記任務的工作目錄比對這台主機的任務紀錄。Git 為該工作目錄建立管理目錄（`git rev-parse --absolute-git-dir` 指向的位置）的時間，須落在執行期間前後各放寬兩分鐘的範圍內。登記該工作目錄的儲存庫也須位於任務的專案目錄或專案列出的儲存庫內。一般情況下，所有推定任務都結束後才開始計算閒置時間。已有明確歸屬的目錄只屬於登記的任務，同時段的其他任務不會成為共同持有人。推定時只取目錄建立前最後開始的執行紀錄，更早開始、只是時間重疊的長時間執行不算；開始時間相同的多筆紀錄才共同持有。登記 `~/atelier-work` 下的專案或其儲存庫後，家目錄下的同名個人副本也受保護。排除工作目錄內的任一子目錄，就會保留該工作目錄和所有快取。

主機最多收到最近開始的兩萬筆執行紀錄。更早的任務可能跨過分界，系統會等到所有省略的執行時段結束並超過兩分鐘，才採信之後建立的目錄。若紀錄遭截斷且無法排除共同任務，會保留該目錄和同組目錄，並在該目錄記下 `incomplete-history`。

- **一般回收**時，只推定出一個任務時，閒置滿 24 小時可回收通過檢查的快取。多個任務時段重疊時，從最後一次檔案或 Git 活動起算，滿 48 小時才可回收快取。若主機允許移除整個工作目錄，還須閒置滿七天、Git 狀態乾淨，且連線確認遠端預設分支已包含該提交。
- **同一專案有同名工作目錄**時，如果其中一個找不到所屬任務，須等它閒置滿 48 小時、Git 乾淨、無鎖、無巢狀儲存庫且無人使用，其他成員才能進行一般回收。掃描錯誤只阻擋相關群組的一般回收，無法界定範圍時保留全部。
- **磁碟用量達 90% 時**，單一目錄依檔案、Git 活動與推定任務結束時間中最晚的一項計算閒置時間。若只有多個任務時間重疊，檔案與 Git 都已閒置滿 48 小時，則以實際活動為準。報告以 `release: "pressure"` 標示推定歸屬的例外。只有 `decision` 為 `removed` 才表示目錄已移除。
- **提前移除整個目錄**須閒置滿 24 小時、無人使用、Git 乾淨，且已合併到遠端預設分支。兩次任務紀錄都確認無主的單一目錄也適用。推定或無主目錄不適用 12 小時的快取回收。限快取模式或停用提前回收時，沿用一般規則。

依上方步驟預覽。實際執行後，在主機資料目錄（預設 `~/.atelier-worker/host-data`）的 `artifact-retention/worktree-caches-latest.json` 查看 `domains["worktree-caches"]`。逐筆看 `worktrees` 的 `ownerSource` 是否為 `run-window`，再看 `attribution` 的比對統計。若 `runsStatus` 為 `absent`、`invalid` 或 `disabled`，表示缺少紀錄、格式錯誤或已停用推定。這時仍按原有歸屬及無主規則處理。

要停用推定，在同一報告目錄建立空檔 `worktree-caches.run-owners.disabled`。移除後從下一輪恢復推定。執行中切換時，主機在下一次檢查時中止該輪，已移除的項目不會還原。

#### 限快取模式

Git 登記只有 ASCII 字母大小寫不同時，掃描器逐層核對裝置、inode 和原生實體路徑，重驗指標及反向指標。只要有一組靠此證據通過，整輪即使沒有主機設定也只處理快取。無法界定影響範圍就停止。已界定的衝突仍保護相關工作群組，允許獨立且符合閒置條件的目錄回收一般快取，不更新成功時間。

限快取的一般回收從最後一次完成、來源、Git 和快取活動中最晚的時間起算，至少等 24 小時。確認無主、單獨且不受掃描錯誤影響的目錄要等 48 小時。同組必須閒置、乾淨、無鎖且沒有人使用。只處理通過內容與專案鎖檔檢查的根目錄 `node_modules`、`.venv`、`.mypy_cache` 及下列開發快取。移除後沒有備份，由專案下次安裝、建置或開發重建。

只有受 Git 追蹤且版本相符的 npm 清單和鎖檔、開發指令恰為 `next dev`，才檢查 `.next/cache/webpack/` 下的 `client-development`、`server-development`、`edge-server-development`。掃描器不執行專案指令。每輪最多深查八個目錄，每半小時輪換起點，壓縮與解壓各限每目標 4 GiB。現行索引必須涵蓋全部編號檔。舊索引若指向長度已變的檔案，或檔案損壞、夾雜其他內容，就保留該編譯器目錄。上層目錄和設定均保留。開發快取不進提前回收。

重建測試需要 Apple Silicon、離線 npm 快取內的 Next.js 15.5.28 與測試鎖定的相依套件。測試在臨時專案啟動兩次開發伺服器，分別在回收前後請求同一頁並確認快取通過檢查。

## What version 1.5.0 protects

Before planning or deleting a cache or a whole worktree, the runner checks other worktrees with the same job name in the same project. It matches Git registrations, submodule checkouts and the project's on-disk layouts. A peer can block deletion but cannot supply ownership. The report uses `sibling-veto` for a group with an active, locked, excluded, dirty, busy, recently used or unverifiable peer. Unrelated projects can reuse the same name.

The runner identifies main checkouts before walking source files. A main checkout remains protected even when it appears only in an ownership record. An external linked checkout with a missing common Git directory stays protected along with every related layout and alias. The runner can continue elsewhere only when it can verify the missing directory and bound the affected paths. Unreadable ownership or an unknown alias boundary stops all deletion. An incomplete repository list blocks early cleanup across the host. Independent ordinary cleanup can continue if the affected paths are known.

Git registrations protect peers under both the registered name and the physical directory name within the declaring project. For missing owner paths, the runner rechecks the existing ancestor and the first missing component before planning or deleting anything. A new alias can change ownership anywhere on the host, so the runner stops and requires a fresh scan.

Ordinary cache cleanup waits 24 hours after the later of task completion or source/Git activity. A lone unowned worktree needs 48 hours. Ordinary removal of a complete worktree requires seven days and Git proof that the remote can restore it.

## 壓力下如何驗證快取

一般掃描無法確認整台主機的安全狀態時，整輪提前回收停止。工作主機在每項檢查前、實際移除前和結束後重新讀取容量。任務快照有效期十分鐘。結案最多核對三份任務快照，其他入口最多兩份。過期、刷新失敗、重新開啟任務或同組歸屬改變時，停止受影響的動作。

每批最多檢查八項。快取、編譯目錄、工作目錄與同組成員各占一個名額，查驗失敗也計入。同類本機快取優先查占用空間較大者，有 webpack 或整個工作目錄時，每 30 分鐘輪換起點。同組名額不足就整組延後，超過八項的群組不拆開回收。單一目錄有超過八個分散的 `__pycache__` 時，分批檢查。1.7.4 起，若上次因保護規則或證據不足而保留整組，且目錄與任務紀錄未變，兩小時內會先查其他組。有空位時仍會重查。上次的結果只影響順序，每次刪除都要重新驗證。1.7.5 起，有快取等待時，工作目錄合計最多先占四個名額，快取用不完的名額再分給工作目錄。

從 1.13.5 起，系統 Python 在驗證一般位元碼時會回報自己的版本標記。後續批次遇到獨立且閒置的 `__pycache__`，若裡面全是可辨識的標準位元碼檔，且任一檔案的版本標記與驗證器不同，就保留整個目錄。該項仍占一個名額。同版快取仍須完整驗證。自訂檔名、同組工作目錄和虛擬環境照原流程查驗。若驗證器在同輪回報不同版本，該輪剩餘項目恢復完整查驗。下一輪重新取得版本。

### 可重建證據及復原方式

掃描器在本機比對完整內容，不下載、不安裝，也不執行專案的重建指令。證據不符就保留。

| 快取 | 驗證依據 | 需要時如何重建 |
| --- | --- | --- |
| `.venv` | 受追蹤的 Python 專案和 uv 鎖檔、啟動檔範本、安裝版本與 RECORD 逐檔雜湊 | `uv sync --frozen` |
| `node_modules` | 受追蹤的 npm 清單與鎖檔、已安裝鎖檔、封存雜湊、套件檔案與執行檔連結 | `npm ci` |
| `__pycache__` | 受追蹤且無修改的同層來源、CPython 版本與最佳化等級、時間或雜湊標頭、完整編譯結果 | 下次載入 Python 模組 |
| `.mypy_cache` | 受追蹤的 Python 專案、mypy 標記及可辨識的 JSON 或 SQLite 結構 | 執行專案的 mypy 檢查 |

例如 `src/__pycache__/item.cpython-311.pyc` 必須能從 `src/item.py` 重新編譯出完全相同的位元組。系統 `/usr/bin/python3 -I -S -B` 在記憶體內編譯，既不執行來源也不載入位元碼。需要編譯驗證時每個目錄最多啟動一次，每批最多八次，每次五秒，輸入最多 16 MiB。缺開發工具、版本不符或有額外檔案就保留。

In version 1.7.2, early cleanup and ordinary cache-only cleanup use the same name checks. A nested file such as `certs/cacert.pem` or `package/credentials.py` can share a protected name if the runner verifies the entire cache. Protected names at the cache root, credential stores such as `.ssh` and `.env`, SSH identity keys and `.git` always keep the cache.

The runner can also remove one verified compiler directory at a time under `.next/cache/webpack/`. It checks only `client-production`, `server-production` and `edge-server-production`. The tracked npm manifest and lock must agree on Next.js and the project must declare a Next build. Each index must reference the exact set of uncompressed numbered packs. A protected dependency can remain while a verified compiler directory is removed. Other builds and the parent `.next` stay in place during early cleanup.

### 可用空間不高於 10% 時提前移除整個目錄

一般回收先檢查相依套件與快取。若預覽已規劃移除快取，整個工作目錄留到下輪再評估。提前移除前會逐項比對 Git 清單，包含外觀像快取的追蹤檔與符號連結本身。任何本機修改、額外目錄或未驗證的忽略檔都會阻止移除。Git 會保留分支，且不強制刪除。

提前回收限儲存庫直接登記在 `.worktrees` 的目錄。webpack 回收仍須有本機分支，且兩次任務紀錄都確認任務已結束。若目錄直接停在某次提交，須閒置滿 48 小時。無論提前移除或閒置滿七天，遠端預設分支都須包含該提交及本機 HEAD 歷史中的每一次提交。無法連線、僅推到功能分支或合併時壓縮了提交，都會保留目錄。復原無分支的目錄時，使用報告中的提交執行 `git worktree add --detach <目錄> <提交>`。

任何任務仍在進行時，即使只根據執行時段推定歸屬，也會保留該工作目錄和同組工作目錄。只有開頭所述「同組僅此目錄、閒置滿 24 小時且磁碟不足」時，才回收它的根層快取。

Next.js 15.5.28 的 `next-env.d.ts` 與 PDF.js 5.5.207 的 197 個靜態檔案須符合已提交的相依版本與產生條件，並通過完整內容校驗。執行 `npm ci` 後，專案的 `npm run dev` 可重建這些檔案。其他版本、改過的檔案及額外內容都保留。

Both ordinary and early checkout removal accept generated Husky stubs in `.husky/_` for a project declaring Husky. Edited hooks, unknown helpers and symlinks in tool output keep the checkout in place.

For Terraform projects, both passes check each download against checksums committed alongside the configuration.

- A provider package must match its address, version and `h1` checksum in the committed `.terraform.lock.hcl`. The checksum covers the filenames and bytes of the binary and optional license.
- A module download requires a committed `SHA256SUMS` listing exactly the files under `.terraform/modules/`, including `modules.json`. Each line contains the SHA-256 digest, two spaces and the path relative to the configuration directory.
- A generated ignored lock file can pass on its own. It cannot verify a provider. Missing or mismatched checksums, extra files, Terraform state and credentials keep the checkout in place.

## 結案掃描

A supporting host calls the service with `source: "completed"` after task completion, at startup and daily. Preview with `diskCleanup.pruneWorktreeCaches` and `{"workerId":"example-worker","dryRun":true,"completed":true}`. The sweep requires two fresh, matching ownership inventories, a linked checkout, clear process and sibling checks and live Git recovery evidence. A directly registered finished task can release its checkout without waiting for idle time, even outside `.worktrees`. The remote default branch or the verified same-name branch on origin must contain HEAD. Local branches remain available.

An inferred owner or a confirmed unowned checkout needs 48 quiet hours and a merge into the remote default branch. A changed owner, active task, local edits, unknown ignored files or failed remote proof keeps the checkout. Under disk pressure, retained checkouts can qualify separately for verified cache removal. The host receives blocked counts and a bounded sample of task IDs. Ordinary sweeps use actual reflog event times where available so log maintenance alone does not restart the idle period.

## 如何核對一輪回收紀錄

等當輪結束，以同一筆 `at` 對照最新報告與歷史紀錄。缺任一份或出現 `scan.blockers.report-write`，這輪就不能算成功。替換最新報告失敗時，歷史會記下未完成與實際回收量。歷史追加失敗時，最新報告會還原為未完成，保留已刪路徑和回收量。兩份紀錄的回收量只計一次。

先查 `source`、`incomplete`、`scan`，再對照 `totalBytes` 與向上取整的 `thresholdBytes`。舊紀錄可能缺這兩欄。`below-threshold` 表示檢查時空間足夠，`relief` 表示原先有壓力、執行中恢復，`invalid-volume` 表示容量不足以判斷。`pressure.allocatedBytes` 已含在 `freedBytes`，請另看 `availableBefore` 和 `availableAfter` 的變化。

在下輪覆寫最新報告前保存私有副本。依 `worktrees` 核對歸屬，依 `kept`、`planned`、`deleted`、`failed` 核對路徑。每份清單最多保留一萬筆，先核對總數。`kept[].detail` 可區分硬性保護（`hard-protected`）、缺鎖檔、套件或來源不符、驗證器不可用、使用中、權限不足或延後。工具缺失、比對不符或延後都要繼續追查，無法單獨證明內容受保護。

### 報告欄位及停止方式

Under the worker's data directory, open `artifact-retention/`. It holds `worktree-caches-latest.json`, `history.jsonl`, `worktree-caches-last-run.json` and the disable files. Check the loaded package version and match the host log and marker to a real disk check. In the latest report, read `domains["worktree-caches"].pressure`. In history, read `pressure`. This optional summary describes a subset of the sweep. The total already includes its deletions and allocated-byte estimate. Compare signed available-space changes separately for each interval. A null space reading means unknown. If the initial or final reading is missing, the runner records a `volume` blocker and retains the completed deletion totals. Compute a change in free space only when both readings are present. APFS shared extents and concurrent writers can make these changes differ from allocated bytes.

Match the UTC `at` value in the latest report with a `worktree-caches` history entry. Check `incomplete` first. A partial sweep can have successful deletions and zero failed unlinks. The host summary and history flag a partial pruned run with `failures["worktree-caches"] = "scan-incomplete"`. Skipped runs keep their skip reason. If writing history fails, the latest file can exist without a matching history entry. Check the host log and the previous success marker in that case.

| Field | Unit and meaning |
| --- | --- |
| `scan.exclusions` | The first inventory counts each excluded child once. `not-worktree` means a directory has no `.git` entry. `unreadable-worktree` means access was denied or a registered checkout has an invalid pointer. Other counts include protected checkout identities. Each appears once under `stale-gitdir`, `main-checkout` or `protected-group`, in that order of precedence. |
| `scan.blockers` | Failure events by phase. For example, `discovery` means an incomplete inventory and `source-walk` means a failed source inspection. Any blocker prevents a new success marker. |
| `scan.queued` | Root caches and compiler directories queued before batching. |
| `pressure.considered`, `planned`, `deleted` | Caches and compiler directories inspected, eligible and fully removed. Preview records eligible targets without deleting them. |
| `domains["worktree-removal"].merged` | Early checkout counts for `considered`, `planned`, `deleted`, `failed` and `deferred`, with checkout reasons in `reasons` and cache reasons in `cacheReasons`. History carries this breakdown under `merged`. |
| `plannedWorktrees`, `removedWorktrees` | Host summary counts for whole checkouts across both passes. These already contribute to the host's overall planned and deleted counts. |

In the latest report, `detail: interpreter-mismatch` identifies a directory retained because the system Python cannot reproduce its bytecode version. It counts once under `merged.cacheReasons["proof-rejected"]` and contributes no freed bytes. History and older reports group several causes under that reason. Use the latest per-directory detail to count version mismatches.

If `pressure.reason` is `target-cap`, check `merged.considered` and `merged.reasons` for first-batch checkout limits and oversized groups. Local cache checks can span multiple batches. Check `pressure.deferred` for remaining caches and `merged.deferred` for remaining checkouts. A checkout-only run can report `no-candidates` for caches and still remove a worktree. A zero plan with `ordinary-incomplete` requires checking the blockers. A zero plan with `below-threshold` means the volume had enough free space. Compare `availableBefore` and `availableAfter` in GiB by dividing bytes by 1,073,741,824. Count `pressure.allocatedBytes` once within `freedBytes`.

Create `artifact-retention/worktree-pressure.disabled` to stop early cleanup while keeping the ordinary rules and sibling protection. Either shared disable file above stops both passes. Remove the corresponding file to resume. A failed refresh, interruption, partial removal or report failure leaves the successful marker unchanged. The next run checks remaining files again under the same lock. It gives no credit for earlier unlinks. Cache contents have no backup.

To restore an early removal, save the matching entry in `domains["worktree-removal"].deleted` from the latest report before the next run replaces it. Use its `name`, `branch` and `head`. For example, from the declaring repository, compare `git rev-parse refs/heads/orchard` with `head`. If they differ or the record is unavailable, leave the branch intact and confirm the commit with the task owner. If they match, run `git worktree add .worktrees/orchard orchard` for that example path. In that checkout, restore dependencies from the lockfile with the command in the table. For a Next.js project, run its normal production build to recreate the packs.

## 公開發版及回退

依 [Mac mini 發版流程](../../docs/mac-mini-ci.md#public-repository)，在 Mac mini 的乾淨最終主線版本依序執行 `npm ci`、`npm run build`、`npm test`、`npm run stage`、`npm run scan`、`npm run verify` 和上方整合測試。執行 `node tools/public-dist.mjs` 再掃描一次。由有權限的維護者將產生的 `source` 與 `output` 填入主線的 `public-dist.yml`。掃描失敗或主線變動就停止，重新檢查。發版成功後核對主機自動載入版本與檔案雜湊。

要暫停提前回收，在主機資料目錄的 `artifact-retention/` 建立 `worktree-pressure.disabled`。要停止所有回收，建立 `disabled` 或 `worktree-caches.disabled`。解除自己建立的對應檔案即可恢復。回退前先停止所有回收，透過 PR 用更高且未使用的版本重發前一版入口及全部腳本。確認政策與載入版本後再恢復。已移除的快取由鎖檔或下次建置重建，沒有備份。

The offline rebuild tests also need npm, python3, uv and uvx with Python 3.12 and mypy 1.19.1 available offline, plus the system SQLite CLI on macOS.

## Report validation

Rust checks the ownership timestamp, pressure counters, volume delta and preview consistency. The host still owns the filesystem, process groups, live ownership checks and final reporting. Completion reports retain the first 20 distinct blocked task IDs while counting every blocked worktree. The disposal registry tracks services only while calls are pending.

After changing the kernel, run `sh rust/build.sh` with the Rust `wasm32-unknown-unknown` target installed. Run `npm run build` and the isolated integration suite above before publication.

The Rust report reader keeps only the latest nonblank line and an unfinished fragment. The original byte ceiling still includes diagnostics. The independent ownership relay sees the original bytes. Rebuild with `sh rust/build.sh` and `npm run build`.

The child sends raw UTF-8 fragments to a dedicated Wasm instance. Rust checks the byte limit, tracks the unfinished line and selects the final nonblank line. Only that line is decoded into a host string. Closing or discarding the stream releases its instance.
