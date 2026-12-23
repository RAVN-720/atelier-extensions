import { messages } from '../../view-ui/i18n'
export { getLocale, useLocale } from '../../view-ui/i18n'

export const { t, msg } = messages({
  "帳號設定": "Account settings",
  "保管庫項目": "Vault item",
  "保管庫項目已刪除": "Vault item deleted",
  "停止同步並清除讀取紀錄，無法復原。保管庫項目和已開的任務會保留。": "This stops syncing and permanently clears the read history. The vault item and existing tasks will remain.",
  "同步中": "Syncing",
  "已刪除": "Deleted",
  "已暫停": "Paused",
  "更換": "Replace",
  "無法讀取設定。": "Couldn’t load settings.",
  "請檢查連線。": "Please check the connection.",
  "連線中…": "Connecting...",
  "選擇 Notion 權杖": "Select a Notion token",
  "頁讀取失敗，會自動重試。": "pages failed to load. Retrying automatically.",
  "這個來源已有同步規則。": "A rule already exists for this source.",
  "請重新整理設定。": "Refresh settings and try again.",
  "請選擇專案。": "Choose a project.",
  "請選擇這個專案的工作流程。": "Choose a workflow in this project.",
  "請貼上 Notion 頁面連結或識別碼。": "Paste a Notion page link or ID.",
  "請選擇由這個帳號建立的頁面。": "Choose a page created by this account.",
  "目前無法讀取 Notion，稍後會重試。": "Could not read Notion. Retrying automatically.",
  "這個權杖屬於另一個 Notion 帳號，請新增連線。": "This token belongs to a different Notion account. Add a connection instead.",
  "這個 Notion 帳號已經連線。": "This Notion account is already connected.",
  "請重新選擇保管庫項目。": "Select the vault item again.",
  "保管庫項目已刪除，請重新選擇。": "That vault item has been deleted. Select another one.",
  "保管庫目前無法解密這個項目。": "The vault cannot decrypt this item right now.",
  "請重新整理連線。": "Refresh the connection list and try again.",
  "Notion 權杖無效，請更換保管庫項目。": "Invalid Notion token. Replace the vault item.",
  "Notion 權杖沒有讀取留言的權限。": "The Notion token cannot read comments.",
  "請選擇你本人的 Notion 權杖。": "Select your personal Notion token."
})
