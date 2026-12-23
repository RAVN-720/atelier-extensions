import { messages } from '../../view-ui/i18n'
export { getLocale, useLocale } from '../../view-ui/i18n'

export const { t, msg } = messages({
  "帳號設定": "Account settings",
  "Google 拒絕了這項操作，請檢查帳號權限。": "Google refused this action. Check your account permissions.",
  "請重新連接 Google 帳號。": "Reconnect your Google account.",
  "無法確認新增結果，請先到 Google 查看。": "Check Google before trying again. We couldn’t confirm if this was created.",
  "重新連接 Google 帳號以管理日曆和活動。": "Reconnect your Google account to manage calendars and events.",
  "請填寫活動名稱和起迄時間。": "Enter an event name, start and end time.",
  "主要日曆": "Primary calendar",
  "時間盒日曆": "Timebox calendar",
  "Google 日曆": "Google Calendar",
  "連接 Google 帳號": "Connect Google account",
  "已連線": "Connected",
  "需要重新連接": "Reconnect required",
  "無法讀取設定。": "Couldn’t load settings.",
  "請檢查連線。": "Please check the connection.",
  "OAuth 用戶端": "OAuth client",
  "重新連接": "Reconnect",
  "時間盒不再讀寫 Google 日曆，無法復原。沒有其他擴充使用這個帳號時，Atelier 會撤銷 Google 授權。Google 日曆裡的「{0}」會保留。": "Timebox stops reading and writing Google Calendar. This cannot be undone. If no other extension uses this account, Atelier revokes Google access. “{0}” stays in Google Calendar.",
  "時間盒不再讀寫 Google 日曆並刪除儲存的授權，無法復原。Google 日曆裡的「{0}」會保留。": "Timebox stops reading and writing Google Calendar and deletes the stored credentials. This cannot be undone. “{0}” stays in Google Calendar."
})
