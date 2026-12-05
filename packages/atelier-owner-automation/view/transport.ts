export interface WorkspaceTransport {call<T>(path:string,input?:unknown,requestId?:string):Promise<T>}
