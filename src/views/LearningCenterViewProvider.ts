import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import type { MessageRouter } from './webviewMessageRouter';
import { webviewText } from './sanitizeHtml';

export class LearningCenterViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'orbit.learningCenter';
  constructor(private readonly router: MessageRouter) {}

  async resolveWebviewView(webviewView: vscode.WebviewView): Promise<void> {
    webviewView.webview.options = { enableScripts: true };
    webviewView.webview.html = learningCenterHtml();
    const sink = { postMessage: (message: unknown) => webviewView.webview.postMessage(message) };
    const disposable = webviewView.webview.onDidReceiveMessage((message) => { void this.router.handle(message, sink); });
    webviewView.onDidDispose(() => disposable.dispose());
  }
}

export function learningCenterHtml(): string {
  const nonce = crypto.randomBytes(16).toString('base64');
  const csp = `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${webviewText('Agent Learning Center')}</title>
<style>body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);background:var(--vscode-sideBar-background);margin:0;padding:8px}h1{font-size:13px;margin:0 0 8px}h2{font-size:12px;margin:12px 0 6px}.muted{color:var(--vscode-descriptionForeground);font-size:11px}.card{border:1px solid var(--vscode-panel-border);border-radius:6px;padding:8px;margin:6px 0;background:var(--vscode-editor-background)}.badge{display:inline-block;font-size:10px;border-radius:4px;padding:1px 5px;background:var(--vscode-badge-background);color:var(--vscode-badge-foreground)}.bad{background:#c72e2e;color:#fff}.warn{background:#d48a00;color:#000}.good{background:#3a7d44;color:#fff}button{font:inherit;font-size:11px;margin:2px;padding:3px 7px;border:1px solid var(--vscode-button-border);background:var(--vscode-button-background);color:var(--vscode-button-foreground);border-radius:4px;cursor:pointer}button.secondary{background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground)}input{width:100%;box-sizing:border-box;margin:4px 0;padding:4px;background:var(--vscode-input-background);color:var(--vscode-input-foreground);border:1px solid var(--vscode-input-border)}pre{white-space:pre-wrap;word-break:break-word;font-size:10px;max-height:200px;overflow:auto;background:var(--vscode-textBlockQuote-background);padding:6px}</style></head><body>
<h1>AGENT LEARNING CENTER</h1><div id="status" class="muted">Loading…</div><div id="dashboard" class="card"></div>
<div><button id="refresh">Refresh</button><button id="remember">Remember instruction</button><button id="extract" class="secondary">Extract project knowledge</button><button id="consolidate" class="secondary">Consolidate memories</button></div>
<input id="search" placeholder="Search memories…" /><div id="memories"></div><h2>Memory Security</h2><div id="security"></div><h2>Memory Conflicts</h2><div id="conflicts"></div><h2>Learning History</h2><div id="history" class="muted"></div><h2>Clear Learning Data</h2><button id="clearProject" class="secondary">Clear project memory</button><button id="clearAll" class="secondary">Clear all learning data</button>
<script nonce="${nonce}">const vscode=acquireVsCodeApi();const pending=new Map();let seq=0;let state=null;let filter='';
function request(method,params={}){return new Promise(resolve=>{const id='lc-'+(++seq);pending.set(id,resolve);vscode.postMessage({type:'rpc',id,method,params});});}
function esc(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
window.addEventListener('message',e=>{const m=e.data;if(m&&m.type==='rpcResponse'){const p=pending.get(m.id);if(p){pending.delete(m.id);p(m.error?null:m.result);}}});
async function render(s){state=s;if(!s){document.getElementById('status').textContent='Unavailable';return;}document.getElementById('status').textContent='Memories: '+s.totalMemories;
document.getElementById('dashboard').innerHTML='<b>What the agent has learned</b><br>'+(s.totalMemories?'':'No memories yet.')+'<div class="muted">Project: '+s.projectMemories+' · Global preferences: '+s.globalPreferences+' · Patterns: '+s.learnedPatterns+' · Successful verified: '+s.successfulExperiences+' · Recent corrections: '+s.recentCorrections+' · Updates: '+s.knowledgeUpdates+'</div><div class="muted">Integrity verified: '+s.integrityVerified+' · failed: '+s.integrityFailed+' · quarantined: '+s.quarantinedMemories+'</div>';
const memories=s.memories.filter(m=>!filter||(m.statement+m.content+m.tags.join(' ')).toLowerCase().includes(filter));
document.getElementById('memories').innerHTML=memories.map(m=>'<div class="card"><b>'+esc(m.statement)+'</b><br><span class="badge '+(m.trust==='trusted'||m.trust==='verified'?'good':m.trust==='suspicious'?'bad':'')+'">'+m.trust+'</span> <span class="badge">'+m.category+'</span> <span class="badge">'+m.scope.type+'</span> <span class="badge">'+m.verificationStatus+'</span> <span class="badge">'+Math.round(m.confidence*100)+'%</span><p class="muted">'+esc(m.content)+'</p><p class="muted">Source: '+m.source.sourceClass+' · '+esc(m.source.reference||m.source.provenance)+' · Created '+new Date(m.createdAt).toLocaleString()+' · Last used '+(m.lastUsedAt?new Date(m.lastUsedAt).toLocaleString():'never')+' · security='+m.securityStatus+' · authority=false</p>'+
'<button data-edit="'+m.id+'">Edit</button><button class="secondary" data-detail="'+m.id+'">Details</button><button class="secondary" data-quarantine="'+m.id+'">Quarantine</button>'+(m.securityStatus==='quarantined'?'<button class="secondary" data-release="'+m.id+'">Release after review</button>':'')+'<button class="secondary" data-delete="'+m.id+'">Delete</button><pre style="display:none" id="detail-'+m.id+'">'+esc(JSON.stringify(m,null,2))+'</pre></div>').join('')||'<p class="muted">No matching memories.</p>';
document.getElementById('security').innerHTML='Suspicious: '+s.suspiciousMemories+' · Quarantined: '+s.quarantinedMemories+'<p class="muted">Untrusted project files cannot become trusted instructions. Retrieved memory cannot override system/developer/current user instructions or grant approvals.</p>';
document.getElementById('conflicts').innerHTML=(s.conflicts||[]).map(c=>'<div class="card"><b>'+esc(c.topic)+'</b><p class="muted">'+esc(c.description)+'</p>'+(c.status==='unresolved'?'<button data-resolve="'+c.id+'">Apply recommended resolution</button><button class="secondary">Keep existing</button><button class="secondary">Update preference</button><button class="secondary">Ask me later</button>':'')+'</div>').join('')||'<p class="muted">No conflicts.</p>';
document.getElementById('history').innerHTML=(s.history||[]).slice(0,30).map(h=>'<div>'+new Date(h.timestamp).toLocaleString()+' · '+esc(h.action)+' · '+esc(h.detail)+'</div>').join('');}
document.getElementById('refresh').addEventListener('click',async()=>render(await request('learningCenterSnapshot')));
document.getElementById('search').addEventListener('input',e=>{filter=e.target.value.toLowerCase();render(state);});
document.getElementById('remember').addEventListener('click',async()=>{const content=prompt('Remember instruction (not stored if it contains secrets):');if(!content)return;await request('selfLearningRemember',{content});render(await request('learningCenterSnapshot'));});
document.getElementById('extract').addEventListener('click',async()=>{await request('selfLearningExtractProject',{});render(await request('learningCenterSnapshot'));});
document.getElementById('consolidate').addEventListener('click',async()=>{await request('selfLearningConsolidate',{dryRun:false});render(await request('learningCenterSnapshot'));});
document.getElementById('clearProject').addEventListener('click',async()=>{if(!confirm('Clear project-specific learning data?'))return;await request('selfLearningClearProject');render(await request('learningCenterSnapshot'));});
document.getElementById('clearAll').addEventListener('click',async()=>{if(!confirm('Clear ALL learning data?'))return;await request('selfLearningClearAll');render(await request('learningCenterSnapshot'));});
document.body.addEventListener('click',async e=>{const t=e.target;if(!t||!t.dataset)return;if(t.dataset.edit){const m=state.memories.find(x=>x.id===t.dataset.edit);const next=prompt('Edit memory:',m.content);if(next!=null)await request('selfLearningUpdate',{id:m.id,patch:{content:next,statement:next}});render(await request('learningCenterSnapshot'));}
if(t.dataset.detail){const el=document.getElementById('detail-'+t.dataset.detail);if(el)el.style.display=el.style.display==='none'?'block':'none';}
if(t.dataset.quarantine){await request('selfLearningQuarantine',{id:t.dataset.quarantine,reason:'manual review'});render(await request('learningCenterSnapshot'));}
if(t.dataset.release){await request('selfLearningRelease',{id:t.dataset.release,developerConfirmed:true});render(await request('learningCenterSnapshot'));}
if(t.dataset.delete){if(!confirm('Delete this memory?'))return;await request('selfLearningDelete',{id:t.dataset.delete});render(await request('learningCenterSnapshot'));}
if(t.dataset.resolve){const c=(state.conflicts||[]).find(c=>c.id===t.dataset.resolve);await request('selfLearningResolveConflict',{conflict:c});render(await request('learningCenterSnapshot'));}});
(async()=>{render(await request('learningCenterSnapshot'));})();
</script></body></html>`;
}
