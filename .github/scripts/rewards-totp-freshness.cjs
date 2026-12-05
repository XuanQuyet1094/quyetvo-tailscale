'use strict';
const fs=require('node:fs'),path=require('node:path');
const helper="export async function waitForFreshTotp(\n    wait: (ms: number) => Promise<unknown>,\n    now: () => number = Date.now\n): Promise<void> {\n    const remaining = 30000 - (now() % 30000)\n    if (remaining < 5000) {\n        await wait(remaining + 100)\n        if (30000 - (now() % 30000) < 5000) {\n            throw new Error('TOTP freshness window unavailable')\n        }\n    }\n}\n";
function patch(root){
 const file=path.join(root,'src/browser/auth/methods/Totp2FALogin.ts');
 const target="                const code = this.generateTotpCode(totpSecret)";
 const legacy="                await waitForFreshTotp(ms => this.bot.utils.wait(ms))\n"+target;
 const injected="                const normalizedTotpSecret = totpSecret.replace(/\\s+/g, '').toUpperCase()\n"+
 "                if (!/^[A-Z2-7]+=*$/.test(normalizedTotpSecret) || /^\\d{6}$/.test(normalizedTotpSecret)) {\n"+
 "                    throw new Error('TOTP secret must be a Base32 setup key, not a six-digit code')\n"+
 "                }\n"+
 "                await waitForFreshTotp(ms => this.bot.utils.wait(ms))\n"+target;
 let source=fs.readFileSync(file,'utf8');
 if(source.includes(legacy) && !source.includes(injected)) source=source.replace(legacy,injected);
 if(source.includes(injected)){
   if(!source.includes("import { waitForFreshTotp } from './TotpFreshness'"))throw new Error('Incomplete TOTP freshness patch');
 }else{
   if(source.split(target).length!==2)throw new Error('Unsupported TOTP source; refusing broad replacement');
   source="import { waitForFreshTotp } from './TotpFreshness'\n"+source.replace(target,injected);
 }
 fs.writeFileSync(path.join(root,'src/browser/auth/methods/TotpFreshness.ts'),helper);
 fs.writeFileSync(file,source);
}
module.exports={patch,helper};

