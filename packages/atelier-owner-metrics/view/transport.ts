export interface WorkspaceTransport {
 call<T=unknown>(path:string,input?:unknown,requestId?:string,signal?:AbortSignal):Promise<T>
 watch(listener:()=>void,signal:AbortSignal,onChat?:(id:string)=>void,onAccounts?:()=>void):Promise<void>
}
export type WorkspaceClient=WorkspaceTransport
