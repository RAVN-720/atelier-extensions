'use strict'

const { createHash } = require('node:crypto')

function createProvider(ReleaseRemoteError) {
  const blocked = (category, reason) =>
    new ReleaseRemoteError('blocked', undefined, category, reason)
  const GRAPHQL = 'https://api.linear.app/graphql'
  // Linear reports credential and permission failures as GraphQL error codes, on HTTP 400 or 200.
  const AUTH_CODES = new Set(['AUTHENTICATION_ERROR', 'FORBIDDEN', 'UNAUTHENTICATED'])
  function authErrorCode(payload) {
    return (
      Array.isArray(payload?.errors) &&
      payload.errors.some(error => typeof error?.extensions?.code === 'string' && AUTH_CODES.has(error.extensions.code))
    )
  }
  const id = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value)
  const sha = bytes => createHash('sha256').update(bytes).digest('hex')
  async function bounded(response, maximum) {
    const declared = Number(response.headers.get('content-length'))
    if (declared > maximum || !response.body) throw new ReleaseRemoteError('blocked')
    const reader = response.body.getReader(),
      chunks = []
    let size = 0
    try {
      for (;;) {
        const next = await reader.read()
        if (next.done) break
        size += next.value.length
        if (size > maximum) throw new ReleaseRemoteError('blocked')
        chunks.push(next.value)
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
    return Buffer.concat(chunks)
  }
  function assetUrl(value) {
    const url = new URL(value)
    if (
      url.protocol !== 'https:' ||
      url.hostname !== 'uploads.linear.app' ||
      url.port ||
      url.username ||
      url.password ||
      url.hash ||
      url.search
    )
      throw blocked('invariant', 'unsafe_asset_url')
    return url
  }
  function uploadUrl(value) {
    const url = new URL(value)
    // Only the provider's private upload buckets; credentials are never sent here.
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      url.hash ||
      !(
        url.hostname === 'uploads.linear.app' ||
        url.hostname === 'storage.googleapis.com' ||
        /^uploads-linear-app\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/.test(url.hostname)
      )
    )
      throw blocked('invariant', 'unsafe_upload_url')
    if (url.hostname === 'storage.googleapis.com' && !/^\/uploads-linear-app\//.test(url.pathname))
      throw blocked('invariant', 'unsafe_upload_url')
    return url
  }

  /** Every request, including asset readback, passes the persisted host reservation. */
  class ReleaseLinearClient {
    #options
    #network

    constructor(options) {
      this.#options = options
      this.#network = options.fetch ?? fetch
    }
    async #request(url, init, mutation, maximum) {
      this.#options.current()
      const callerSignal = this.#options.signal
      callerSignal?.throwIfAborted()
      this.#options.reserve(mutation)
      this.#options.current()
      callerSignal?.throwIfAborted()
      const timeout = AbortSignal.timeout(init.method === 'PUT' ? 60_000 : 30_000)
      let response
      try {
        response = await this.#network(url, {
          ...init,
          redirect: 'error',
          signal: callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout,
        })
        callerSignal?.throwIfAborted()
      } catch {
        throw new ReleaseRemoteError(mutation ? 'uncertain' : 'retry')
      }
      this.#options.current()
      if (response.status === 429) {
        const header = response.headers.get('retry-after'),
          now = (this.#options.now ?? Date.now)()
        const delay = header && /^\d+$/.test(header) ? Number(header) * 1000 : header ? Date.parse(header) - now : 60_000
        throw new ReleaseRemoteError(
          'retry',
          now + (Number.isFinite(delay) && delay > 0 ? Math.min(delay, 86_400_000) : 60_000),
        )
      }
      if (!response.ok) {
        if (response.status >= 500) throw new ReleaseRemoteError(mutation ? 'uncertain' : 'retry')
        // Only requests carrying the Linear credential can prove a credential/permission failure.
        const credentialed = new Headers(init.headers).has('authorization')
        if (credentialed && (response.status === 401 || response.status === 403))
          throw blocked('auth', `http_${response.status}`)
        if (url === GRAPHQL && (await this.#graphqlAuthFailure(response))) throw blocked('auth', 'graphql_auth_error')
        throw blocked('service', `http_${response.status}`)
      }
      try {
        const bytes = await bounded(response, maximum)
        callerSignal?.throwIfAborted()
        this.#options.current()
        return bytes
      } catch (error) {
        if (mutation) throw new ReleaseRemoteError('uncertain')
        if (callerSignal?.aborted) throw new ReleaseRemoteError('retry')
        throw error
      }
    }
    /** Reads only the bounded error body; nothing from it leaves this method except a boolean. */
    async #graphqlAuthFailure(response) {
      try {
        return authErrorCode(JSON.parse(Buffer.from(await bounded(response, 65_536)).toString('utf8')))
      } catch {
        return false
      }
    }
    async #graphql(query, variables, mutation = false) {
      if (!this.#options.key) throw blocked('auth', 'missing_api_key')
      const bytes = await this.#request(
        GRAPHQL,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: this.#options.key },
          body: JSON.stringify({ query, variables }),
        },
        mutation,
        1_048_576,
      )
      let payload
      try {
        payload = JSON.parse(Buffer.from(bytes).toString('utf8'))
      } catch {
        throw new ReleaseRemoteError(mutation ? 'uncertain' : 'blocked')
      }
      if (payload?.errors?.length) {
        if (payload.errors.some(error => error?.extensions?.code === 'RATELIMITED'))
          throw new ReleaseRemoteError('retry', (this.#options.now ?? Date.now)() + 60_000)
        // A rejected credential on a mutation still stays uncertain; the circuit holds reconciliation anyway.
        if (authErrorCode(payload))
          throw new ReleaseRemoteError(mutation ? 'uncertain' : 'blocked', undefined, 'auth', 'graphql_auth_error')
        throw new ReleaseRemoteError(mutation ? 'uncertain' : 'blocked')
      }
      if (!payload?.data) throw new ReleaseRemoteError(mutation ? 'uncertain' : 'blocked')
      return payload.data
    }
    async issue(issueId, expected) {
      if (!id(issueId)) throw new ReleaseRemoteError('blocked')
      const data = await this.#graphql(
        'query($id:String!){ organization{id} issue(id:$id){id state{id type} team{id states(first:100){nodes{id type} pageInfo{hasNextPage}}}}}',
        { id: issueId },
      )
      const issue = data.issue,
        states = issue?.team?.states
      if (
        !id(issue?.id) ||
        !id(issue?.team?.id) ||
        !id(data.organization?.id) ||
        !id(issue?.state?.id) ||
        !Array.isArray(states?.nodes) ||
        states.pageInfo?.hasNextPage !== false
      )
        throw new ReleaseRemoteError('blocked')
      const completed = states.nodes.filter(state => state.type === 'completed' && id(state.id))
      if (issue.id !== issueId) throw blocked('scope', 'issue_identity_mismatch')
      if (completed.length !== 1) throw new ReleaseRemoteError('blocked')
      const result = {
        issueId: issue.id,
        teamId: issue.team.id,
        workspaceId: data.organization.id,
        stateId: issue.state.id,
        stateType: issue.state.type,
        completedStateId: completed[0].id,
      }
      if (
        expected &&
        (result.issueId !== expected.issueId ||
          result.teamId !== expected.teamId ||
          result.workspaceId !== expected.workspaceId)
      )
        throw blocked('scope', 'issue_scope_mismatch')
      this.#options.succeeded?.()
      return result
    }
    async comment(commentId, scope, body) {
      if (!id(commentId) || body.length > 40_000) throw new ReleaseRemoteError('blocked')
      // The singular lookup throws INPUT_ERROR for reserved, unsent UUIDs.
      // An exact-id connection distinguishes absence from a failed read.
      const data = await this.#graphql(
        'query($id:ID!){comments(filter:{id:{eq:$id}},first:2){nodes{id body issue{id team{id}}} pageInfo{hasNextPage}}}',
        { id: commentId },
      )
      if (!Array.isArray(data.comments?.nodes) || data.comments.nodes.length > 1 || data.comments.pageInfo?.hasNextPage !== false)
        throw new ReleaseRemoteError('blocked')
      const comment = data.comments.nodes[0]
      if (!comment) {
        this.#options.succeeded?.()
        return false
      }
      if (comment.id !== commentId || comment.issue?.id !== scope.issueId || comment.issue?.team?.id !== scope.teamId)
        throw blocked('scope', 'comment_scope_mismatch')
      if (comment.body !== body) throw new ReleaseRemoteError('blocked')
      this.#options.succeeded?.()
      return true
    }
    async createComment(commentId, scope, body) {
      if (
        !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(commentId) ||
        !body.trim() ||
        body.length > 40_000
      )
        throw new ReleaseRemoteError('blocked')
      await this.issue(scope.issueId, scope)
      const data = await this.#graphql(
        'mutation($input:CommentCreateInput!){commentCreate(input:$input){success comment{id}}}',
        { input: { id: commentId, issueId: scope.issueId, body } },
        true,
      )
      if (data.commentCreate?.success !== true || data.commentCreate?.comment?.id !== commentId)
        throw new ReleaseRemoteError('uncertain')
      if (!(await this.comment(commentId, scope, body))) throw new ReleaseRemoteError('uncertain')
    }
    async complete(scope) {
      const issue = await this.issue(scope.issueId, scope)
      if (issue.stateType === 'canceled') throw new ReleaseRemoteError('blocked')
      if (issue.stateType !== 'completed') {
        const data = await this.#graphql(
          'mutation($id:String!,$state:String!){issueUpdate(id:$id,input:{stateId:$state}){success}}',
          { id: issue.issueId, state: issue.completedStateId },
          true,
        )
        if (data.issueUpdate?.success !== true) throw new ReleaseRemoteError('uncertain')
      }
      if ((await this.issue(scope.issueId, scope)).stateType !== 'completed') throw new ReleaseRemoteError('uncertain')
    }
    async readAsset(asset, expectedHash) {
      const bytes = await this.#request(
        assetUrl(asset).href,
        { headers: { authorization: this.#options.key } },
        false,
        12 * 1024 * 1024,
      )
      if (sha(bytes) !== expectedHash) throw blocked('invariant', 'asset_hash_mismatch')
      this.#options.succeeded?.()
      return true
    }
    async upload(bytes, mime, checkpoint) {
      if (!bytes.length || bytes.length > 12 * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(mime))
        throw new ReleaseRemoteError('blocked')
      const hash = sha(bytes)
      const data = await this.#graphql(
        'mutation($type:String!,$name:String!,$size:Int!){fileUpload(contentType:$type,filename:$name,size:$size,makePublic:false){success uploadFile{uploadUrl assetUrl headers{key value}}}}',
        { type: mime, name: `evidence-${hash.slice(0, 16)}.${mime.split('/')[1]}`, size: bytes.length },
        true,
      )
      const upload = data.fileUpload?.uploadFile
      if (data.fileUpload?.success !== true || !upload || !Array.isArray(upload.headers) || upload.headers.length > 20)
        throw new ReleaseRemoteError('uncertain')
      const destination = uploadUrl(upload.uploadUrl),
        asset = assetUrl(upload.assetUrl).href
      const headers = new Headers({ 'content-type': mime, 'cache-control': 'private, max-age=31536000' })
      for (const header of upload.headers) {
        if (
          typeof header?.key !== 'string' ||
          typeof header.value !== 'string' ||
          header.key.length > 100 ||
          header.value.length > 2048 ||
          !/^(content-type|cache-control|x-goog-[a-z-]+|x-amz-[a-z-]+)$/i.test(header.key)
        )
          throw new ReleaseRemoteError('blocked')
        headers.set(header.key, header.value)
      }
      checkpoint(asset)
      await this.#request(destination.href, { method: 'PUT', headers, body: Buffer.from(bytes) }, true, 64_000)
      await this.readAsset(asset, hash)
      return asset
    }
  }

  return {
    createClient: options => new ReleaseLinearClient(options),
    assetUrl,
    acceptsIssueId: value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  }
}

function activate(context) {
  context.releaseTrackers.registerProvider('linear', createProvider(context.releaseTrackers.helpers.ReleaseRemoteError))
}

module.exports = { activate }
