import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import type { MessageRouter } from './webviewMessageRouter';

export class EnvironmentHealthViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'orbit.environmentHealth';
  private view?: vscode.WebviewView;

  constructor(private readonly router: MessageRouter) {}

  async resolveWebviewView(webviewView: vscode.WebviewView): Promise<void> {
    this.view = webviewView;
    webviewView.webview.options = { enableScripts: true };
    webviewView.webview.html = environmentHealthHtml();
    const sink = { postMessage: (message: unknown) => webviewView.webview.postMessage(message) };
    const disposable = webviewView.webview.onDidReceiveMessage((message) => { void this.router.handle(message, sink); });
    webviewView.onDidDispose(() => { disposable.dispose(); this.view = undefined; });
  }
}

export function environmentHealthHtml(): string {
  const nonce = crypto.randomBytes(16).toString('base64');
  const csp = `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'`;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Environment Health</title>
<style>
body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);background:var(--vscode-sideBar-background);padding:8px;margin:0}
h1{font-size:13px;margin:0 0 8px}.muted{color:var(--vscode-descriptionForeground);font-size:11px}.card{border:1px solid var(--vscode-panel-border);border-radius:6px;padding:8px;margin:8px 0;background:var(--vscode-editor-background)}
.badge{display:inline-block;border-radius:4px;padding:1px 5px;font-size:10px;background:var(--vscode-badge-background);color:var(--vscode-badge-foreground)}.critical{background:#c72e2e;color:#fff}.high{background:#d48a00;color:#000}.medium{background:#5b8def;color:#fff}.low{background:#3a7d44;color:#fff}
button{font:inherit;font-size:11px;margin:2px 2px 2px 0;padding:3px 7px;border:1px solid var(--vscode-button-border);background:var(--vscode-button-background);color:var(--vscode-button-foreground);border-radius:4px;cursor:pointer}button.secondary{background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground)}button:disabled{opacity:.5;cursor:default}
pre{white-space:pre-wrap;word-break:break-word;font-size:10px;background:var(--vscode-textBlockQuote-background);padding:6px;border-radius:4px;max-height:200px;overflow:auto}
</style></head><body>
<h1>ENVIRONMENT HEALTH</h1>
<div id="status" class="muted">Diagnosing…</div>
<div id="overview" class="card"></div>
<div><button id="refresh">Refresh</button><button id="clear" class="secondary">Clear history</button></div>
<h2 style="font-size:12px">Detected Issues & Repair Center</h2><div id="issues"></div>
<h2 style="font-size:12px">Diagnostic History / Timeline</h2><div id="history" class="muted"></div>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const pending = new Map(); let seq = 0; let last = null;
function request(method, params={}) { return new Promise((resolve)=>{ const id='eh-'+(++seq); pending.set(id,resolve); vscode.postMessage({type:'rpc',id,method,params}); }); }
function esc(s){ return String(s??'').replace(/[&<>"']/g,(c)=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
window.addEventListener('message',(e)=>{ const m=e.data; if(m&&m.type==='rpcResponse'){ const p=pending.get(m.id); if(p){pending.delete(m.id);p(m.error?null:m.result);}}});
function render(state){ last=state; if(!state){document.getElementById('status').textContent='Unavailable';return;}
 document.getElementById('status').textContent='Status: '+state.status+(state.overview.lastDiagnosticAt?(' · '+new Date(state.overview.lastDiagnosticAt).toLocaleString()):'');
 document.getElementById('overview').innerHTML='<b>'+esc(state.overview.os)+' · '+esc(state.overview.arch)+'</b><br>Shell: '+esc(state.overview.shell||'unknown')+'<br>Node: '+esc(state.overview.nodeVersion||'unknown')+' · Python: '+esc(state.overview.pythonVersion||'unknown')+' · Git: '+esc(state.overview.gitVersion||'unknown')+'<br>Package managers: '+esc((state.overview.packageManagers||[]).join(', ')||'unknown')+'<br>Workspace: '+esc(state.overview.workspaceRoot||'none');
 const proposals=Object.fromEntries((state.proposals||[]).map(p=>[p.issueId,p]));
 document.getElementById('issues').innerHTML=(state.issues||[]).map(issue=>{ const p=proposals[issue.id]; return '<div class="card"><b>'+esc(issue.title)+'</b> <span class="badge '+issue.severity+'">'+issue.severity+'</span> <span class="badge">'+issue.status+'</span><p class="muted">'+esc(issue.description)+'</p><p>Root cause: '+esc(issue.rootCause||'unknown')+'<br>Confidence: '+Math.round((issue.confidence||0)*100)+'%'+(issue.affectedTool?'<br>Tool: '+esc(issue.affectedTool):'')+'</p>'+(p?'<p><b>Proposed:</b> '+esc(p.description)+'<br>Risk: '+p.risk+' · '+p.actions.length+' action(s)<br>Expected: '+esc(p.expectedOutcome)+'</p>':'')+
   '<button data-apply="'+issue.id+'" data-prop="'+(p?p.id:'')+'" '+((!p||!p.actions.length||!p.requiresApproval)?'disabled':'')+'>Apply Fix</button><button class="secondary" data-tech="'+issue.id+'">Show Technical Details</button><button class="secondary" data-copy="'+issue.id+'">Copy Suggested Commands</button><button class="secondary" data-dismiss="'+issue.id+'">Dismiss</button>'+(p?'<pre style="display:none" id="tech-'+issue.id+'">'+esc(JSON.stringify({issue,proposal:p},null,2))+'</pre>':'')+'</div>';}).join('')||'<p class="muted">No issues detected.</p>';
 document.getElementById('history').innerHTML=(state.history||[]).slice(0,30).map(h=>'<div>'+new Date(h.timestamp).toLocaleString()+' · '+esc(h.kind)+' · '+esc(h.title)+(h.verified===false?' (unverified)':h.success?' (verified)':'')+'</div>').join('');
}
document.getElementById('refresh').addEventListener('click',async()=>{document.getElementById('status').textContent='Diagnosing…';render(await request('scanEnvironmentHealth'));});
document.getElementById('clear').addEventListener('click',async()=>{await request('clearEnvironmentHealth');render(await request('scanEnvironmentHealth'));});
document.body.addEventListener('click',async(e)=>{ const t=e.target; if(!t||!t.dataset)return;
 if(t.dataset.apply){ const issueId=t.dataset.apply; const proposalId=t.dataset.prop; await request('applyEnvironmentRepair',{issueId,proposalId,approval:{approved:true,approvedByUser:true,proposalId,issueId}}); render(await request('environmentHealthSnapshot')); }
 if(t.dataset.tech){ const el=document.getElementById('tech-'+t.dataset.tech); if(el) el.style.display=el.style.display==='none'?'block':'none'; }
 if(t.dataset.copy){ const s=last&&last.issues.find(i=>i.id===t.dataset.copy); const p=(last.proposals||[]).find(p=>p.issueId===t.dataset.copy); await navigator.clipboard.writeText((p&&p.suggestedCommands||[]).join('\\n')); }
 if(t.dataset.dismiss){ await request('dismissEnvironmentIssue',{issueId:t.dataset.dismiss}); render(await request('environmentHealthSnapshot')); }
});
(async()=>{render(await request('scanEnvironmentHealth'));})();
</script></body></html>`;
}
