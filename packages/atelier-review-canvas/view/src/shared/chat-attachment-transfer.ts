import viewCatalog from '../../../messages.compiled.json'
import { compiledMessages } from '../../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)

const CHAT_ATTACHMENT_CHUNK_BYTES = 1024 * 1024
const CHAT_ATTACHMENT_UPLOAD_EXPIRED_MESSAGE = '上傳暫存已清除，請重新傳送附件。'
interface ChatAttachmentUploadInput { name: string; dataBase64: string; conversationId?: string; upload: { id: string; offset: number; totalBytes: number } }

/** Electron serializes daemon failures as plain errors with an IPC prefix. */
function isTransferFailure(error: unknown, code: string, message: string): boolean {
  if (!error || typeof error !== 'object') return false
  const failure = error as { code?: string; message?: string }
  if (failure.code === code) return true
  return typeof failure.message === 'string'
    && failure.message.replace(/^Error invoking remote method ['"]atelier:call['"]: (?:Error: )?/, '') === message
}

/** Rate limits bound traffic, not file size. Preserve the same chunk while waiting. */
async function transferRequest<T>(request: () => Promise<T>, signal?: AbortSignal, current?: () => boolean): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted || current?.() === false) throw new DOMException('Transfer cancelled', 'AbortError')
    try { return await request() } catch (error) {
      if (attempt >= 12 || !isTransferFailure(error, 'rate_limited', uiText('請求過於頻繁，請稍後重試。'))) throw error
      await new Promise<void>((resolve, reject) => {
        const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(new DOMException('Transfer cancelled', 'AbortError')) }
        const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve() }, 5_000)
        signal?.addEventListener('abort', abort, { once: true })
        if (signal?.aborted) abort()
      })
    }
  }
}

export interface AttachmentUploadProgress { id: string; offset: number; path?: string }

/** Only one slice is encoded at a time; the caller retains progress for retry. */
export async function uploadAttachmentChunks(file: Blob, name: string, progress: AttachmentUploadProgress,
  save: (input: ChatAttachmentUploadInput, offset: number) => Promise<{ path: string }>,
  options: { conversationId?: string; signal?: AbortSignal; current?: () => boolean } = {}): Promise<string> {
  const check = () => { if (options.signal?.aborted || options.current?.() === false) throw new DOMException('Upload cancelled', 'AbortError') }
  check()
  if (progress.path) return progress.path
  let restarted = false
  do {
    check()
    const offset = progress.offset
    const slice = file.slice(offset, offset + CHAT_ATTACHMENT_CHUNK_BYTES)
    const dataBase64 = await readAttachmentSlice(slice, options.signal)
    check()
    let result: { path: string }
    try {
      result = await transferRequest(() => save({ name, dataBase64, upload: { id: progress.id, offset, totalBytes: file.size }, ...(options.conversationId ? { conversationId: options.conversationId } : {}) }, offset), options.signal, options.current)
    } catch (error) {
      check()
      if (offset > 0 && !restarted && isTransferFailure(error, 'attachment_upload_expired', CHAT_ATTACHMENT_UPLOAD_EXPIRED_MESSAGE)) {
        restarted = true
        progress.id = crypto.randomUUID()
        progress.offset = 0
        continue
      }
      throw error
    }
    check()
    if (offset + slice.size === file.size) {
      if (!result.path) throw new Error(uiText('附件尚未儲存完成，請重試'))
      progress.path = result.path
      return result.path
    }
    if (result.path) throw new Error(uiText('附件傳輸尚未完成'))
    progress.offset = offset + slice.size
  } while (progress.offset < file.size)
  throw new Error(uiText('附件傳輸尚未完成'))
}

export function readAttachmentSlice(file: Blob, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    const done = () => signal?.removeEventListener('abort', cancel)
    const cancel = () => { done(); reader.abort(); reject(new DOMException('Read cancelled', 'AbortError')) }
    reader.onload = () => { done(); resolve(String(reader.result).split(',')[1] || '') }
    reader.onerror = () => { done(); reject(new Error(uiText('讀取失敗，請重新加入附件'))) }
    if (signal?.aborted) { cancel(); return }
    signal?.addEventListener('abort', cancel, { once: true })
    try { reader.readAsDataURL(file) } catch (error) { done(); reject(error) }
  })
}
