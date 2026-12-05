'use strict';
const fs=require('node:fs'),path=require('node:path');
const helper=`export async function bootstrapWithRetry(
    operation: () => Promise<unknown>,
    wait: (ms: number) => Promise<unknown>,
    checkAbort: () => void
): Promise<void> {
    checkAbort()
    try {
        await operation()
    } catch (error) {
        checkAbort()
        const message = error instanceof Error ? error.message : ''
        if (!message.includes('page.goto: net::ERR_HTTP2_PROTOCOL_ERROR at https://rewards.bing.com/earn')) throw error
        await wait(1500)
        checkAbort()
        await operation()
    }
}
`;
function patch(root) {
 const file=path.join(root,'src/browser/auth/LoginSession.ts');
 const target='            await this.bot.rewards.bootstrap(page)';
 const injected='            await bootstrapWithRetry(\n'+
 '                () => this.bot.rewards.bootstrap(page),\n'+
 '                ms => this.bot.utils.wait(ms),\n'+
 '                () => this.bot.signal.throwIfAborted()\n'+
 '            )';
 const imported="import { bootstrapWithRetry } from './BootstrapRetry'";
 let source=fs.readFileSync(file,'utf8');
 if(source.includes(injected)){
  if(!source.includes(imported))throw new Error('Incomplete bootstrap retry patch');
 }else{
  if(source.split(target).length!==2)throw new Error('Unsupported bootstrap source');
  source=imported+'\n'+source.replace(target,injected);
 }
 fs.writeFileSync(path.join(root,'src/browser/auth/BootstrapRetry.ts'),helper);
 fs.writeFileSync(file,source);
}
module.exports={patch,helper};
