import { messages } from '../../view-ui/i18n'
export { getLocale, useLocale } from '../../view-ui/i18n'

export const { t, msg } = messages({
  "主機可能已收到變更。請重試確認結果。": "The host may have already received the changes. Please try again to confirm the result.",
  "使用率降到 {0}%": "Usage dropped to {0}%",
  "在等可用帳號": "Waiting for an available account",
  "對話失敗，需要查看": "Conversation failed. Please view.",
  "已儲存": "Saved",
  "已刪除": "Deleted",
  "已取消": "Canceled",
  "已通知：今日次數已滿": "Notified: Limit reached today",
  "已通知：在等可用帳號": "Notified: Waiting for an available account",
  "已通知：清理沒有釋出空間": "Notified: Cleanup with no available space",
  "最新磁碟清理資料讀取失敗，顯示的是上次結果：": "Failed to read the latest disk cleanup data. The displayed result is from the previous attempt:",
  "最近紀錄": "Recent activity",
  "正在儲存…": "Saving...",
  "沒有釋出空間": "No space freed",
  "使用率": "Disk usage",
  "{0}%，剩 {1} GB · {2} 量測": "{0}%, {1} GB free · Checked {2}",
  "確認上次變更": "Confirm last change",
  "磁碟空間": "Disk space",
  "磁碟清理": "Disk cleanup",
  "磁碟清理設定": "Disk cleanup settings",
  "自動清理": "Automatic cleanup",
  "請先在主機啟用磁碟清理擴充。": "Please enable the disk cleanup extension on the host first.",
  "讀不到磁碟清理設定：": "Unable to read disk cleanup settings:",
  "進行中": "In progress",
  "釋出 {0} GB": "Released {0} GB",
  "重試讀取": "Try again",
  "開清理任務 · {0}%": "Open cleanup task · {0}%",
  "（模擬）": " (simulated)"
})
