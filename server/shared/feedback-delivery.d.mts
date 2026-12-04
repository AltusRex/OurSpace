export const FEEDBACK_REPO: string;
export const CLAIM_SECONDS: number;
export function keyOk(key: unknown): key is string;
export function issueUrlOk(url: unknown): url is string;
export function marker(key: string): string;
export function deliverIssue(row: {export_key:string;created_at:number;retry:boolean}, issue: {title:string;body:string;labels:string[]}, token:string, fetcher?: (url:string,init:RequestInit)=>Promise<Response>): Promise<string>;
