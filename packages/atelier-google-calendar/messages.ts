import { messages } from '../../view-ui/i18n'
export { getLocale, useLocale } from '../../view-ui/i18n'

export const { t, msg } = messages({
  "Google 日曆": "Google Calendar",
  "連接 Google 帳號": "Connect Google account",
  "已連線": "Connected",
  "需要重新連接": "Needs reconnecting",
  "無法讀取設定。": "Couldn’t load settings.",
  "請檢查連線。": "Please check the connection.",
  "OAuth 用戶端": "OAuth client",
  "重新連接": "Reconnect",
  "時間盒不再讀寫 Google 日曆，無法復原。沒有其他擴充使用這個帳號時，Atelier 會撤銷 Google 授權。Google 日曆裡的「{0}」會保留。": "Timebox stops reading and writing Google Calendar. This cannot be undone. If no other extension uses this account, Atelier revokes Google access. “{0}” stays in Google Calendar.",
  "時間盒不再讀寫 Google 日曆並刪除儲存的授權，無法復原。Google 日曆裡的「{0}」會保留。": "Timebox stops reading and writing Google Calendar and deletes the stored credentials. This cannot be undone. “{0}” stays in Google Calendar."
})
