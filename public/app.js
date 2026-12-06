'use strict';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const enc = value => encodeURIComponent(String(value ?? ''));
const statusNames = {draft:'草稿',ready:'已整理',review:'待复习'};
const relationNames = {prerequisite:'前置知识',related:'相关概念',example:'例子',explains:'解释'};
const icons = {
  home:'<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z"/>',
  note:'<path d="M14 2H5a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9Z"/><path d="M14 2v7h7M8 13h8M8 17h6"/>',
  book:'<path d="M4 3h7a2 2 0 0 1 2 2v16a4 4 0 0 0-4-2H3V4a1 1 0 0 1 1-1ZM13 5a2 2 0 0 1 2-2h6v16h-4a4 4 0 0 0-4 2"/>',
  network:'<circle cx="12" cy="5" r="3"/><circle cx="5" cy="18" r="3"/><circle cx="19" cy="18" r="3"/><path d="m10.5 7.5-4 8m7-8 4 8M8 18h8"/>',
  route:'<circle cx="6" cy="5" r="3"/><circle cx="18" cy="19" r="3"/><path d="M9 5h7a4 4 0 0 1 0 8H8a3 3 0 0 0 0 6h7"/>',
  trash:'<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/>',
  search:'<circle cx="10.8" cy="10.8" r="7.2"/><path d="m16 16 5 5"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
  upload:'<path d="M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5"/>',
  download:'<path d="M12 3v13m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  arrow:'<path d="M4 12h16m-6-6 6 6-6 6"/>',
  chevron:'<path d="m9 5 7 7-7 7"/>',
  down:'<path d="m6 9 6 6 6-6"/>',
  up:'<path d="m6 15 6-6 6 6"/>',
  check:'<path d="m5 12 4 4L19 6"/>',
  circle:'<circle cx="12" cy="12" r="9"/>',
  question:'<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 4 2c-1 .5-1.5 1-1.5 2M12 17h.01"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  star:'<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9Z"/>',
  spark:'<path d="m12 3 2.3 6.7L21 12l-6.7 2.3L12 21l-2.3-6.7L3 12l6.7-2.3Z"/><path d="M20 2v4M18 4h4"/>',
  edit:'<path d="m16 3 5 5M4 20l5-1L21 7a2.2 2.2 0 0 0-4-4L5 15Z"/>',
  more:'<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  close:'<path d="m6 6 12 12M6 18 18 6"/>',
  menu:'<path d="M4 6h16M4 12h16M4 18h16"/>',
  lock:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3"/>',
  shield:'<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6Z"/><path d="m8 12 3 3 5-6"/>',
  info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
  link:'<path d="m10 13 4-4M9 15l-2 2a3 3 0 0 1-4-4l4-4a3 3 0 0 1 4 0m2 0 4-4a3 3 0 0 1 4 4l-4 4a3 3 0 0 1-4 0"/>',
  external:'<path d="M14 3h7v7M10 14 21 3M10 4H4v16h16v-6"/>',
  history:'<path d="M3 11a9 9 0 1 1 2 7M3 4v7h7M12 7v5l4 2"/>',
  refresh:'<path d="M20 7a8 8 0 0 0-14-3L3 7m0-5v5h5M4 17a8 8 0 0 0 14 3l3-3m0 5v-5h-5"/>',
  save:'<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12l4 4v12a2 2 0 0 1-2 2Z"/><path d="M7 3v6h10V3M7 21v-8h10v8"/>',
  logout:'<path d="M9 3H4v18h5M10 12h11m-5-5 5 5-5 5"/>',
  code:'<path d="m8 5-6 7 6 7M16 5l6 7-6 7m-3-16-2 20"/>',
  list:'<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  quote:'<path d="M3 5h7v7H5v7H3Zm11 0h7v7h-5v7h-2Z"/>',
  table:'<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/>',
  file:'<path d="M14 2H5v20h14V7Zm0 0v5h5M8 12h8M8 16h8"/>',
  folder:'<path d="M3 7V4h6l3 3h9v13H3Z"/>',
  eye:'<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  tag:'<path d="M3 3h8l10 10-8 8L3 11Z"/><circle cx="7" cy="7" r="1"/>',
  warning:'<path d="m12 3 10 18H2Z"/><path d="M12 9v5M12 18h.01"/>'
};
const icon = (name, cls = '') => `<svg class="icon ${esc(cls)}" viewBox="0 0 24 24" aria-hidden="true">${icons[name] || icons.note}</svg>`;
const state = {auth:null,data:null,route:null,routeKey:'',loading:false,routeError:'',currentNote:null,currentConcept:null,trash:[],searchNotes:[],sources:new Map(),editor:null,modal:null,homeFilter:'all',mobileNav:false,view:'edit',routeToken:0,allowRoute:false,lastHash:'',importFiles:[],pathDraft:null,aiDraft:null,revisions:[]};

class ApiError extends Error { constructor(message, status, data) {super(message);this.status=status;this.data=data;} }
async function api(path, {method='GET',body} = {}) {
  const headers = {Accept:'application/json'};
  if (method !== 'GET' && method !== 'HEAD') {headers['Content-Type']='application/json';headers['X-CSRF-Token']=state.auth?.csrfToken || '';}
  const response = await fetch(path,{method,credentials:'same-origin',headers,...(body !== undefined ? {body:JSON.stringify(body)} : method !== 'GET' && method !== 'HEAD' ? {body:'{}'} : {})});
  let result; try { result = await response.json(); } catch { result = {error:'服务器返回了无法读取的响应，请重试。'}; }
  if (!response.ok) throw new ApiError(result.error || `请求失败（${response.status}）`,response.status,result);
  return result;
}
function toast(message, error=false) {const element=document.createElement('div');element.className=`toast${error?' error':''}`;element.innerHTML=`${icon(error?'warning':'check')}<span>${esc(message)}</span>`;$('#toast-root').append(element);setTimeout(()=>element.remove(),error?7000:4200);}
function dateTime(value) {if(!value)return '尚未记录';const d=new Date(value);return Number.isNaN(d.getTime())?'时间未知':d.toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false,timeZone:'Asia/Shanghai'});}
function relative(value) {if(!value)return '';const d=new Date(value);if(Number.isNaN(d.getTime()))return '';const diff=Math.max(0,Date.now()-d.getTime());if(diff<60000)return '刚刚';if(diff<3600000)return `${Math.floor(diff/60000)} 分钟前`;if(diff<86400000)return `${Math.floor(diff/3600000)} 小时前`;if(diff<604800000)return `${Math.floor(diff/86400000)} 天前`;return d.toLocaleDateString('zh-CN',{month:'numeric',day:'numeric',timeZone:'Asia/Shanghai'});}
function bytes(value) {return value>=1048576?`${(value/1048576).toFixed(1)} MB`:`${Math.max(1,Math.round(value/1024))} KB`;}
function course(id) {return state.data?.courses.find(item=>item.id===id);}
function courseName(id) {return course(id)?.name || (id?'未分类课程':'未分类');}
function concept(id) {return state.data?.concepts.find(item=>item.id===id);}
function color(value) {return /^#[\da-f]{3,8}$/i.test(value || '')?value:'#8fa6c8';}
function noteSummary(note) {return note.summary || note.content?.replace(/[#*`>\[\]]/g,'').replace(/\s+/g,' ').slice(0,115) || '还没有正文，打开这条笔记继续记录。';}
function sortedNotes(notes) {return [...notes].sort((a,b)=>new Date(b.updatedAt)-new Date(a.updatedAt));}
function pill(note) {return `<span class="badge ${esc(note.status)}">${esc(statusNames[note.status] || '草稿')}</span>${note.isExample?'<span class="badge example">示例</span>':''}`;}
function courseOptions(selected='',allowEmpty=true) {return `${allowEmpty?'<option value="">未分类</option>':''}${(state.data?.courses||[]).map(item=>`<option value="${esc(item.id)}"${selected===item.id?' selected':''}>${esc(item.name)}</option>`).join('')}`;}
function safeUrl(value) {try {const trimmed=String(value).trim();if(/[\u0000-\u001f\u007f]/.test(trimmed))return null;const url=new URL(trimmed,location.origin);return ['http:','https:','mailto:'].includes(url.protocol)?url.href:null;}catch{return null;}}
function markdown(text) {
  if(!window.marked?.parse)return `<div>${esc(text).replace(/\n/g,'<br>')}</div>`;
  const renderer=new window.marked.Renderer();
  renderer.html=token=>esc(typeof token==='string'?token:token.text || '');
  let result;try{result=window.marked.parse(String(text||''),{renderer,gfm:true,breaks:true});}catch{return `<p>${esc(text)}</p>`;}
  const template=document.createElement('template');template.innerHTML=result;
  const allowed=new Set(['P','BR','STRONG','EM','B','I','S','DEL','H1','H2','H3','H4','H5','H6','UL','OL','LI','BLOCKQUOTE','PRE','CODE','A','HR','TABLE','THEAD','TBODY','TR','TH','TD']);
  [...template.content.querySelectorAll('*')].forEach(element=>{
    if(!allowed.has(element.tagName)){element.replaceWith(document.createTextNode(element.tagName==='IMG'?`[图片：${element.getAttribute('alt')||'附件'}]`:element.textContent||''));return;}
    const href=element.tagName==='A'?safeUrl(element.getAttribute('href')||''):null;
    for(const attribute of [...element.attributes])element.removeAttribute(attribute.name);
    if(element.tagName==='A'&&href){element.setAttribute('href',href);element.setAttribute('target','_blank');element.setAttribute('rel','noopener noreferrer');}
  });
  return template.innerHTML;
}
function routeFromHash() {const raw=location.hash.replace(/^#\/?/,'') || 'home';const [path,query='']=raw.split('?');return {path,parts:path.split('/'),params:new URLSearchParams(query)};}
function navigate(path) {
  if(state.saving&&state.editor?.dirty){toast('正在保存笔记，请稍候。');return;}
  if(state.editor?.dirty && !window.confirm('这条笔记还有未保存的修改。确定离开吗？'))return;
  state.editor=null;state.mobileNav=false;state.allowRoute=true;
  const hash=`#/${path}`;if(location.hash===hash){state.allowRoute=false;loadRoute();return;}location.hash=hash;
}
async function refreshData() {state.data=await api('/api/bootstrap');state.auth={...state.auth,user:state.data.user,demo:state.data.demo,aiConfigured:state.data.aiConfigured};}
async function init() {
  try{state.auth=await api('/api/auth/status');if(!state.auth.authenticated){renderAuth();return;}await refreshData();await loadRoute();}
  catch(error){$('#app').innerHTML=`<main class="initial-loading"><div class="brand-symbol">辣</div><h1>暂时无法打开学习库</h1><p>${esc(error.message)}</p><button class="button" data-action="reload">${icon('refresh')}重新连接</button></main>`;}
}
function renderAuth() {
  const setup=state.auth?.needsSetup;
  $('#app').innerHTML=`<main class="auth-layout"><section class="auth-story"><div class="brand"><div class="brand-symbol">辣</div><div><div class="brand-title">辣椒学习库</div><div class="eyebrow">LAJIAO · PERSONAL KNOWLEDGE</div></div></div><div class="auth-copy"><div class="eyebrow">A LITTLE LEARNING, EVERY DAY</div><h1>把学过的知识，<br>慢慢连起来。</h1><p>留下一条笔记，理清一个概念。<br>让每次重新打开，都能接着上次的思路。</p></div><div class="auth-story-foot">个人笔记 · 可追溯来源 · 由你掌握的学习记录</div></section><section class="auth-form-wrap"><form class="auth-form" data-form="auth"><h2>${setup?'建立你的学习库':'欢迎回来'}</h2><p class="muted">${setup?'完成首次设置，开始整理你的笔记与学习资料。':'登录后，继续整理属于你的知识与学习线索。'}</p><div class="form-error" role="alert"></div>${setup?'<div class="form-field"><label for="setup-name">怎么称呼你</label><input id="setup-name" name="name" maxlength="60" autocomplete="name" placeholder="你的名字" required></div><div class="form-field"><label for="setup-token">初始化口令</label><input id="setup-token" name="setupToken" type="password" autocomplete="off" placeholder="由部署者提供" required><div class="help-text">首次启用需要服务器设置的初始化口令。</div></div>':''}<div class="form-field"><label for="login-password">${setup?'设置登录密码':'登录密码'}</label><input id="login-password" name="password" type="password" autocomplete="${setup?'new-password':'current-password'}" ${setup?'minlength="12"':''} placeholder="${setup?'建议至少 12 位，混合字母、数字与符号':'输入你的密码'}" required></div><button class="button primary" type="submit">${setup?'创建学习库':'打开学习库'}</button><p class="auth-note">${icon('lock')} 内容保存在学习库服务器，登录后才可访问。</p></form></section></main>`;
}
function navItem(path,label,iconName,count) {const active=state.route?.parts[0]===path && !state.route?.params.get('course');return `<a href="#/${path}" class="nav-item${active?' active':''}" data-nav="${path}">${icon(iconName)}<span>${label}</span>${count!==undefined?`<span class="nav-count">${count}</span>`:''}</a>`;}
function shell(content) {
  const data=state.data;const q=state.route?.params.get('q')||'';const activeCourse=state.route?.params.get('course')||'';
  return `<div class="app-shell${state.mobileNav?' nav-open':''}"><button class="mobile-overlay" data-action="close-nav" aria-label="关闭导航"></button><aside class="sidebar"><a class="brand" href="#/home" data-nav="home"><div class="brand-symbol">辣</div><div><div class="brand-title">辣椒学习库</div><div class="eyebrow">PERSONAL KNOWLEDGE</div></div></a><div class="nav-label">我的学习空间</div><nav aria-label="主要导航">${navItem('home','学习工作台','home')}${navItem('notes','全部笔记','note',data.stats.notes)}${navItem('concepts','概念网络','network',data.stats.concepts)}${navItem('paths','学习路径','route',data.paths.length)}</nav><div class="sidebar-divider"></div><div class="nav-label"><span>课程与主题</span><button class="icon-button" data-action="add-course" aria-label="新建课程">${icon('plus')}</button></div><nav class="course-list" aria-label="课程筛选">${data.courses.map(item=>`<a class="nav-item course-link${activeCourse===item.id?' active':''}" href="#/notes?course=${enc(item.id)}" data-nav="notes?course=${enc(item.id)}"><span class="course-dot" style="background:${color(item.color)}"></span><span class="course-name">${esc(item.name)}</span><span class="nav-count">${data.notes.filter(n=>n.course===item.id).length}</span></a>`).join('')||'<div class="empty-inline" style="padding:0 13px">从一门课程开始整理。</div>'}</nav><div class="sidebar-bottom"><a class="nav-item${state.route?.parts[0]==='trash'?' active':''}" href="#/trash" data-nav="trash">${icon('trash')}<span>回收站</span></a><button class="nav-item" data-action="export-all">${icon('download')}<span>导出学习库</span></button><button class="ai-sidebar" data-action="settings" style="text-align:left;width:calc(100% - 10px)"><div class="ai-sidebar-head"><span class="status-dot${data.aiConfigured?' on':''}"></span>${data.aiConfigured?'智能助手已连接':'智能助手待连接'}</div><p>${data.aiConfigured?'整理与提问会引用你的学习资料。':'笔记、搜索与概念关联已可正常使用。'}</p></button><div class="sidebar-foot">${icon('shield')}<span>个人空间 · 内容由你掌握</span></div></div></aside><div class="main-shell"><header class="topbar"><button class="icon-button mobile-menu" data-action="toggle-nav" aria-label="打开导航">${icon('menu')}</button><label class="search-field">${icon('search')}<span class="sr-only">搜索笔记与概念</span><input id="global-search" type="search" autocomplete="off" placeholder="搜索笔记与概念…" value="${esc(q)}"><kbd class="key-hint">⌘ K</kbd></label><div class="topbar-actions"><button class="button quiet ask-top" data-action="ask">${icon('spark')}问问辣椒</button><div class="topbar-divider"></div><button class="profile-button" data-action="settings" aria-label="账户与学习库设置"><span class="avatar">${esc(data.user?.name?.slice(0,1)||'我')}</span><span class="profile-name">${esc(data.user?.name||'我的空间')}</span>${icon('down')}</button></div></header>${data.demo?`<div class="demo-banner">${icon('info')}<span>当前是演示学习库，展示的是虚构示例资料；请勿录入敏感个人信息。</span></div>`:''}<main class="workspace" id="main-content" tabindex="-1">${content}</main></div></div>`;
}
function heading(title,subtitle,actions='',eyebrow='MY LEARNING SPACE') {return `<div class="page-heading"><div><div class="eyebrow">${eyebrow}</div><h1>${title}</h1><p>${subtitle}</p></div>${actions?`<div class="heading-actions">${actions}</div>`:''}</div>`;}
function empty(title,description,action,label,iconName='note') {return `<div class="empty-state"><div class="empty-icon">${icon(iconName)}</div><h3>${title}</h3><p>${description}</p>${action?`<button class="button primary" data-action="${action}">${icon('plus')}${label}</button>`:''}</div>`;}
function renderNoteRow(note) {
  return `<article class="note-row"><a class="note-icon${note.type==='exercise'?' exercise':''}" href="#/note/${enc(note.id)}" data-nav="note/${enc(note.id)}" aria-label="打开${esc(note.title)}">${icon(note.type==='exercise'?'code':'note')}</a><div class="note-row-main"><a class="note-row-title" href="#/note/${enc(note.id)}" data-nav="note/${enc(note.id)}">${esc(note.title||'未命名笔记')}</a><div class="note-row-summary">${esc(noteSummary(note))}</div><div class="note-meta"><span>${esc(courseName(note.course))}</span><span class="sep"></span>${pill(note)}${note.conceptIds.slice(0,2).map(id=>concept(id)?`<a class="tag" href="#/concept/${enc(id)}" data-nav="concept/${enc(id)}">${esc(concept(id).name)}</a>`:'').join('')}</div></div><div class="note-row-end"><span class="relative-time">${relative(note.updatedAt)}</span><button class="icon-button${note.favorite?' active':''}" data-action="favorite" data-id="${esc(note.id)}" aria-label="${note.favorite?'取消收藏':'收藏笔记'}" title="${note.favorite?'取消收藏':'收藏笔记'}">${icon('star')}</button></div></article>`;
}
function renderHome() {
  const data=state.data;let notes=sortedNotes(data.notes);const latest=[...notes].sort((a,b)=>new Date(b.lastVisitedAt||b.updatedAt)-new Date(a.lastVisitedAt||a.updatedAt))[0];
  const questions=notes.flatMap(note=>note.questions.filter(q=>!q.resolved).map(q=>({...q,note}))).slice(0,3);
  const filtered=notes.filter(note=>state.homeFilter==='review'?note.status==='review':state.homeFilter==='favorite'?note.favorite:true).slice(0,5);
  const continuePanel=latest?`<section class="continue-panel"><div class="continue-copy"><div class="continue-kicker">${icon('book')}继续上次的思路</div><h2>${esc(latest.title)}</h2><p>${esc(courseName(latest.course))} · ${latest.lastVisitedAt?`上次查看于 ${dateTime(latest.lastVisitedAt)}`:`更新于 ${dateTime(latest.updatedAt)}`}</p><a class="button small primary" href="#/note/${enc(latest.id)}" data-nav="note/${enc(latest.id)}">继续学习</a></div><div class="continue-illustration" aria-hidden="true"><div class="paper-shape"><i></i><i></i><i></i></div><div class="paper-check">${icon('check')}</div></div></section>`:`<section class="continue-panel"><div class="continue-copy"><div class="continue-kicker">${icon('book')}从第一条记录开始</div><h2>给今天学到的知识，一个位置。</h2><p>写下笔记，或导入已有资料，再把相关概念连起来。</p><button class="button small primary" data-action="new-note">写第一条笔记</button></div><div class="continue-illustration" aria-hidden="true"><div class="paper-shape"><i></i><i></i><i></i></div></div></section>`;
  return `${heading('学习工作台','一条条记录，让知识慢慢连起来。',`<button class="button" data-action="import">${icon('upload')}导入资料</button><button class="button primary" data-action="new-note">${icon('plus')}新建笔记</button>`)}<div class="home-grid"><div class="home-content">${continuePanel}<div class="stats-strip">${[['notes','篇笔记','note'],['concepts','个概念','network'],['questions','个待解疑问','question'],['sources','份来源资料','link']].map(([key,label,ico])=>`<div class="stat"><div class="stat-value">${data.stats[key]||0}</div><div class="stat-label">${icon(ico)}${label}</div></div>`).join('')}</div><div class="section-head"><div><div class="section-kicker">RECENT NOTES</div><h2>最近的笔记</h2></div><a class="button quiet" href="#/notes" data-nav="notes">查看全部</a></div><div class="filter-row">${[['all','全部笔记'],['review','待复习'],['favorite','已收藏']].map(([value,label])=>`<button class="filter-chip${state.homeFilter===value?' active':''}" data-action="home-filter" data-value="${value}">${label}</button>`).join('')}<span class="filter-spacer"></span><span class="small muted" style="font-size:12px">最近更新</span></div><div class="note-list">${filtered.map(renderNoteRow).join('')||empty('这里还没有笔记',state.homeFilter==='review'?'把需要再看一遍的笔记标为“待复习”。':state.homeFilter==='favorite'?'点击笔记旁的星标，把常用内容留在手边。':'从一段文字、一份资料开始，慢慢建立你的知识库。',state.homeFilter==='all'?'new-note':'', '新建笔记')}</div></div><aside class="home-rail"><section class="rail-section"><div class="section-head"><h3>还想弄清楚</h3><span class="badge">${data.stats.questions||0}</span></div>${questions.length?questions.map(q=>`<div class="rail-question"><span class="question-icon">${icon('question')}</span><div><a class="rail-question-title" href="#/note/${enc(q.note.id)}" data-nav="note/${enc(q.note.id)}">${esc(q.text)}</a><div class="rail-question-source">来自 ${esc(q.note.title)}</div></div></div>`).join(''):'<p class="empty-inline">把暂时没弄懂的问题记在笔记里，下次接着想。</p>'}</section><section class="rail-section"><div class="section-head"><h3>顺着概念找笔记</h3><a href="#/concepts" data-nav="concepts" aria-label="查看所有概念">查看全部</a></div><div class="rail-tags">${data.concepts.slice(0,8).map(item=>`<a class="tag" href="#/concept/${enc(item.id)}" data-nav="concept/${enc(item.id)}">${esc(item.name)}</a>`).join('')||'<p class="empty-inline">从笔记中的一个关键词开始。</p>'}</div></section><section class="rail-section"><div class="section-head"><h3>我的学习路径</h3><a href="#/paths" data-nav="paths" aria-label="查看学习路径">查看全部</a></div>${data.paths.slice(0,2).map(path=>`<div class="rail-path"><a href="#/paths" data-nav="paths">${esc(path.title)}</a><div class="progress-track"><div class="progress-fill" style="width:${path.conceptIds.length?Math.round(path.completedIds.length/path.conceptIds.length*100):0}%"></div></div><div class="progress-caption"><span>按自己的节奏推进</span><span>${path.completedIds.length} / ${path.conceptIds.length}</span></div></div>`).join('')||'<p class="empty-inline">把概念排成顺序，留好下一步的线索。</p>'}</section><section class="rail-section"><h3>留下的学习足迹</h3>${data.activity.slice(0,3).map(item=>`<div class="activity-item"><span class="activity-dot"></span><div><p>${esc(item.title)}</p><time>${relative(item.createdAt)}</time></div></div>`).join('')||'<p class="empty-inline">保存和查看笔记后，这里会记录学习足迹。</p>'}</section><div class="tip-note">${icon('info')}<span>记录访问不代表已经掌握。复习的进度，由你自己确认。</span></div></aside></div>`;
}
function renderNotes() {
  const params=state.route.params;const q=params.get('q')||'';const selectedCourse=params.get('course')||'';const status=params.get('status')||'';
  const concepts=q?state.data.concepts.filter(c=>(!selectedCourse||c.course===selectedCourse)&&`${c.name} ${c.description} ${(c.aliases||[]).join(' ')}`.toLowerCase().includes(q.toLowerCase())):[];
  return `<div class="page-full">${heading(q?'搜索结果':selectedCourse?esc(courseName(selectedCourse)):'全部笔记',q?`与“${esc(q)}”相关的笔记与概念。`:'把资料、例题和思考，放在一处。',`<button class="button" data-action="import">${icon('upload')}导入</button><button class="button primary" data-action="new-note">${icon('plus')}新建笔记</button>`,'MY NOTEBOOK')}<div class="list-toolbar"><div class="filter-row" style="margin:0">${[['','全部'],['draft','草稿'],['ready','已整理'],['review','待复习']].map(([value,label])=>`<button class="filter-chip${status===value?' active':''}" data-action="note-filter" data-value="${value}">${label}</button>`).join('')}</div><select class="small-select" id="notes-course-filter" aria-label="按课程筛选"><option value="">全部课程</option>${courseOptions(selectedCourse,false)}</select></div><div class="list-count">${state.searchNotes.length} 篇笔记${concepts.length?` · ${concepts.length} 个相关概念`:''}</div>${concepts.length?`<div class="search-section-label">相关概念</div><div class="rail-tags">${concepts.map(item=>`<a class="tag" href="#/concept/${enc(item.id)}" data-nav="concept/${enc(item.id)}">${icon('network')}${esc(item.name)}</a>`).join('')}</div><div class="search-section-label">相关笔记</div>`:'<div style="height:20px"></div>'}<div class="note-list">${state.searchNotes.map(renderNoteRow).join('')||empty(q?'没有找到对应笔记':'还没有这类笔记',q?'试试更短的关键词，或选择其他课程。':'新建一条笔记，或导入已有学习资料。',q?'':'new-note','新建笔记','search')}</div><div class="page-bottom-note">${icon('lock')} 仅搜索当前个人学习库，回收站内容不会出现在结果中。</div></div>`;
}
function renderNote() {
  const note=state.currentNote;if(!note)return '';
  return `<div class="breadcrumbs"><a href="#/notes" data-nav="notes">全部笔记</a>${icon('chevron')}<a href="#/notes?course=${enc(note.course)}" data-nav="notes?course=${enc(note.course)}">${esc(courseName(note.course))}</a>${icon('chevron')}<span>笔记详情</span></div><div class="detail-layout"><article class="detail-article"><div class="note-meta">${pill(note)}<span>${note.type==='exercise'?'例题与练习':'学习笔记'}</span></div><div class="detail-title-row"><h1 class="detail-title">${esc(note.title)}</h1><button class="icon-button${note.favorite?' active':''}" style="margin-top:17px" data-action="favorite" data-id="${esc(note.id)}" aria-label="${note.favorite?'取消收藏':'收藏笔记'}">${icon('star')}</button></div><div class="note-meta"><span>${dateTime(note.updatedAt)} 更新</span><span class="sep"></span><span>版本 ${note.version}</span><span class="sep"></span><span>${note.content.length.toLocaleString()} 字符</span></div><div class="detail-actions"><a class="button primary" href="#/edit/${enc(note.id)}" data-nav="edit/${enc(note.id)}">${icon('edit')}编辑笔记</a><button class="button" data-action="organize" data-id="${esc(note.id)}">${icon('spark')}智能整理</button><button class="button" data-action="ask" data-id="${esc(note.id)}">${icon('question')}围绕笔记提问</button><button class="icon-button" data-action="revisions" data-id="${esc(note.id)}" aria-label="查看历史版本" title="历史版本">${icon('history')}</button><a class="icon-button" href="/api/notes/${enc(note.id)}/export" download aria-label="导出 Markdown" title="导出 Markdown">${icon('download')}</a><button class="icon-button" data-action="delete-note" data-id="${esc(note.id)}" aria-label="移入回收站" title="移入回收站">${icon('trash')}</button></div><div class="markdown">${note.content?markdown(note.content):'<p class="muted">正文还是空的，点击“编辑笔记”开始记录。</p>'}</div><div class="article-footer"><span>笔记内容由你确认与维护。</span><button class="text-link" data-action="revisions" data-id="${esc(note.id)}">${icon('history')}查看版本记录</button></div></article><aside class="detail-rail"><section class="detail-rail-section"><div class="section-head"><h3>关联的概念</h3><a href="#/edit/${enc(note.id)}" data-nav="edit/${enc(note.id)}" class="icon-button" aria-label="编辑概念关联">${icon('plus')}</a></div><div class="rail-tags">${note.conceptIds.map(id=>concept(id)?`<a class="tag" href="#/concept/${enc(id)}" data-nav="concept/${enc(id)}">${esc(concept(id).name)}</a>`:'').join('')||'<p class="empty-inline">编辑笔记时，选择相关概念。</p>'}</div></section><section class="detail-rail-section"><h3>来源与资料</h3>${note.sourceIds.map(id=>{const source=state.sources.get(id);return `<button class="source-link text-link" data-action="source" data-id="${esc(id)}">${icon('link')}<span>${esc(source?.name||'查看来源附件')}</span></button>`;}).join('')||'<p class="empty-inline">这是一条手工笔记。可以在正文中补充原文链接。</p>'}</section><section class="detail-rail-section"><div class="section-head"><h3>我的疑问</h3><button class="icon-button" data-action="add-note-question" data-id="${esc(note.id)}" aria-label="添加疑问">${icon('plus')}</button></div>${note.questions.map(q=>`<div class="question-item${q.resolved?' resolved':''}"><button class="question-check" data-action="toggle-question" data-id="${esc(note.id)}" data-question="${esc(q.id)}" aria-label="${q.resolved?'重新标记为待解决':'标记为已解决'}">${q.resolved?icon('check'):''}</button><p>${esc(q.text)}</p></div>`).join('')||'<p class="empty-inline">保留没想明白的地方，下次接着思考。</p>'}</section><div class="tip-note">${icon('info')}<span>“已整理”代表笔记状态，并不代表已经掌握知识。</span></div></aside></div>`;
}
function renderConcepts() {
  const chosen=state.route.params.get('course')||'';const items=state.data.concepts.filter(c=>!chosen||c.course===chosen);
  return `${heading('概念网络','点开一个概念，找到笔记、来源和仍未解决的问题。',`<button class="button primary" data-action="add-concept">${icon('plus')}新建概念</button>`,'CONNECTED KNOWLEDGE')}<div class="list-toolbar"><div class="list-count">${items.length} 个概念 · ${state.data.relations.length} 条明确关系</div><select class="small-select" id="concept-course-filter" aria-label="筛选概念课程"><option value="">全部课程</option>${courseOptions(chosen,false)}</select></div>${items.length?`<div class="concept-grid">${items.map(item=>`<a class="concept-card" href="#/concept/${enc(item.id)}" data-nav="concept/${enc(item.id)}"><div class="concept-card-top">${icon('network')}${item.isExample?'<span class="badge example">示例</span>':''}</div><h3>${esc(item.name)}</h3><p>${esc(item.description||'还没有概念说明，打开后补上一句话。')}</p><div class="concept-card-footer"><span>${esc(courseName(item.course))}</span><span>${state.data.notes.filter(n=>n.conceptIds.includes(item.id)).length} 篇笔记</span></div></a>`).join('')}</div>`:empty('从一个概念开始','例如“进程调度”或“地址解析”。为它关联资料，留下关系的依据。','add-concept','新建概念','network')}<div class="page-bottom-note">${icon('info')} 关系需要说明依据；文字相似并不代表存在前置、解释或因果关系。</div>`;
}
function renderConcept() {
  const info=state.currentConcept;if(!info)return '';const item=info.concept;const questions=info.notes.flatMap(n=>n.questions.filter(q=>!q.resolved).map(q=>({...q,note:n})));
  return `<div class="breadcrumbs"><a href="#/concepts" data-nav="concepts">概念网络</a>${icon('chevron')}<span>${esc(courseName(item.course))}</span></div>${heading(esc(item.name),`${esc(courseName(item.course))}${item.isExample?' · 示例概念':''}`,`<button class="button" data-action="edit-concept" data-id="${esc(item.id)}">${icon('edit')}编辑概念</button><button class="button primary" data-action="add-relation" data-id="${esc(item.id)}">${icon('plus')}建立关系</button>`,'CONCEPT EXPLORER')}<p class="concept-description">${esc(item.description||'还没有概念说明，点击“编辑概念”补充。')}</p>${item.aliases.length?`<div class="rail-tags" style="margin-bottom:20px">${item.aliases.map(alias=>`<span class="tag">${esc(alias)}</span>`).join('')}</div>`:''}<div class="concept-summary"><span>${icon('note')}${info.notes.length} 篇关联笔记</span><span>${icon('link')}${info.sources.length} 份来源</span><span>${icon('question')}${questions.length} 个待解疑问</span></div><div class="detail-layout"><div><div class="section-head"><h2>笔记与例题</h2><button class="text-link" data-action="new-note-concept" data-id="${esc(item.id)}">${icon('plus')}写一条笔记</button></div><div class="note-list">${info.notes.map(renderNoteRow).join('')||empty('还没有关联笔记','编辑笔记时选择这个概念，或围绕它开始一条新记录。','new-note-current-concept','新建笔记')}</div>${questions.length?`<section style="margin-top:30px"><h2>还没想明白的问题</h2>${questions.map(q=>`<div class="rail-question">${icon('question')}<div><a class="rail-question-title" href="#/note/${enc(q.note.id)}" data-nav="note/${enc(q.note.id)}">${esc(q.text)}</a><div class="rail-question-source">来自 ${esc(q.note.title)}</div></div></div>`).join('')}</section>`:''}</div><aside class="detail-rail"><section class="detail-rail-section"><div class="section-head"><h3>与其他概念的关系</h3><button class="icon-button" data-action="add-relation" data-id="${esc(item.id)}" aria-label="添加概念关系">${icon('plus')}</button></div>${info.relations.map(relation=>{const outgoing=relation.from===item.id;const other=concept(outgoing?relation.to:relation.from);return `<div class="relation-item"><div class="relation-type">${outgoing?'此概念 →':'→ 此概念'} · ${esc(relationNames[relation.type]||relation.type)} ${relation.status==='suggested'?'<span class="badge suggested">待确认</span>':''}</div><div class="relation-top"><a href="#/concept/${enc(other?.id||'')}" data-nav="concept/${enc(other?.id||'')}">${esc(other?.name||'未找到概念')}</a></div><p class="relation-evidence">${esc(relation.evidence||'尚未补充依据')}</p><div class="relation-actions">${relation.status==='suggested'?`<button class="text-link" data-action="confirm-relation" data-id="${esc(relation.id)}">确认这条关系</button>`:''}${relation.sourceNoteId?`<a class="text-link" href="#/note/${enc(relation.sourceNoteId)}" data-nav="note/${enc(relation.sourceNoteId)}">查看依据笔记</a>`:''}<button class="text-link" data-action="delete-relation" data-id="${esc(relation.id)}">删除关系</button></div></div>`;}).join('')||'<p class="empty-inline">建立关系时写下依据，之后回看才知道为什么连接。</p>'}</section><section class="detail-rail-section"><h3>原始资料</h3>${info.sources.map(source=>`<button class="source-link text-link" data-action="source" data-id="${esc(source.id)}">${icon('link')}<span>${esc(source.name)}</span></button>`).join('')||'<p class="empty-inline">相关笔记的来源会汇集在这里。</p>'}</section><section class="detail-rail-section"><h3>所在学习路径</h3>${info.paths.map(path=>`<a class="source-link" href="#/paths" data-nav="paths">${icon('route')}${esc(path.title)}</a>`).join('')||'<p class="empty-inline">在“学习路径”中把相关概念排成顺序。</p>'}</section></aside></div>`;
}
function renderPaths() {
  return `<div class="page-full">${heading('学习路径','把概念排成顺序，知道这次学到哪里、下次从哪里开始。',`<button class="button primary" data-action="add-path">${icon('plus')}新建路径</button>`,'ONE STEP AT A TIME')}${state.data.paths.map(path=>`<section class="path-card"><div class="path-card-head"><div><h2>${esc(path.title)}</h2><p>已确认完成 ${path.completedIds.length} / ${path.conceptIds.length} 个步骤</p></div><div style="display:flex;gap:7px"><button class="button small" data-action="edit-path" data-id="${esc(path.id)}">${icon('edit')}调整顺序</button><button class="icon-button" data-action="delete-path" data-id="${esc(path.id)}" aria-label="删除路径">${icon('trash')}</button></div></div><div class="path-steps">${path.conceptIds.map((id,index)=>{const done=path.completedIds.includes(id);return `<div class="path-step${done?' done':''}"><div class="path-step-body"><span class="step-number">${done?icon('check'):String(index+1).padStart(2,'0')}</span><a href="#/concept/${enc(id)}" data-nav="concept/${enc(id)}">${esc(concept(id)?.name||'未找到概念')}</a><button class="step-toggle" data-action="toggle-path-step" data-id="${esc(path.id)}" data-concept="${esc(id)}">${done?'已完成 · 撤销':'标记这步完成'}</button></div></div>`;}).join('')}</div><div class="path-note">学习顺序和完成状态由你确认，访问笔记不会自动推进。</div></section>`).join('')||empty('给学习留一条清楚的线索','选择已有概念，再调整先后顺序。你可以随时改变路线。','add-path','新建学习路径','route')}</div>`;
}
function renderTrash() {return `<div class="page-full">${heading('回收站','暂时放下的笔记，仍然可以找回来。','','RECYCLE BIN')}<div class="notice">${icon('info')}<span>这里的笔记已从搜索、概念关联与问答检索中移除。恢复后会重新出现。</span></div>${state.trash.map(note=>`<article class="trash-row"><div class="note-icon">${icon('note')}</div><div class="trash-row-info"><h3>${esc(note.title)}</h3><p>${esc(courseName(note.course))} · ${dateTime(note.deletedAt)} 移入</p></div><div class="trash-actions"><button class="button small" data-action="restore-note" data-id="${esc(note.id)}">${icon('refresh')}恢复笔记</button></div></article>`).join('')||empty('回收站是空的','移入回收站的笔记会出现在这里。你可以随时恢复。','','','trash')}</div>`;}
function createEditor(note=null) {return {id:note?.id||null,version:note?.version||null,title:note?.title||'',content:note?.content||'',course:note?.course||state.route?.params.get('course')||'',status:note?.status||'draft',type:note?.type||'note',conceptIds:[...(note?.conceptIds||[])],sourceIds:[...(note?.sourceIds||[])],questions:structuredClone(note?.questions||[]),favorite:note?.favorite||false,dirty:false};}
function renderEditor() {
  const edit=state.editor;if(!edit)return '';
  return `<div class="editor-page"><div class="editor-heading"><div class="breadcrumbs"><a href="#/notes" data-nav="notes">全部笔记</a>${icon('chevron')}<span>${edit.id?'编辑笔记':'新建笔记'}</span></div><div class="editor-heading-actions"><span class="save-indicator" id="save-indicator">${edit.dirty?'有未保存修改':'修改后请保存'}</span><button class="button" data-action="cancel-edit">取消</button><button class="button primary" data-action="save-note">${icon('save')}保存笔记</button></div></div><label class="sr-only" for="editor-title">笔记标题</label><input class="editor-title" id="editor-title" maxlength="240" placeholder="为这条笔记起个名字" value="${esc(edit.title)}"><div class="editor-meta"><label>课程<select id="editor-course">${courseOptions(edit.course)}</select></label><label>状态<select id="editor-status">${Object.entries(statusNames).map(([value,label])=>`<option value="${value}"${edit.status===value?' selected':''}>${label}</option>`).join('')}</select></label><label>类型<select id="editor-type"><option value="note"${edit.type==='note'?' selected':''}>学习笔记</option><option value="exercise"${edit.type==='exercise'?' selected':''}>例题与练习</option></select></label><button class="text-link" data-action="add-course">${icon('plus')}新课程</button></div><div class="editor-layout"><div class="editor-surface"><div class="editor-toolbar" role="toolbar" aria-label="文字格式工具栏"><button class="toolbar-button" data-action="format" data-format="heading" title="标题" aria-label="插入二级标题">H₂</button><button class="toolbar-button" data-action="format" data-format="bold" title="加粗" aria-label="加粗"><b>B</b></button><button class="toolbar-button" data-action="format" data-format="italic" title="斜体" aria-label="斜体"><i>I</i></button><span class="toolbar-divider"></span><button class="toolbar-button" data-action="format" data-format="list" title="项目列表" aria-label="项目列表">${icon('list')}</button><button class="toolbar-button" data-action="format" data-format="quote" title="引用" aria-label="引用">${icon('quote')}</button><button class="toolbar-button" data-action="format" data-format="link" title="插入链接" aria-label="插入链接">${icon('link')}</button><button class="toolbar-button" data-action="format" data-format="code" title="代码块" aria-label="代码块">${icon('code')}</button><button class="toolbar-button" data-action="format" data-format="table" title="表格" aria-label="插入表格">${icon('table')}</button><div class="editor-view-switch">${[['edit','编辑'],['preview','预览'],['split','对照']].map(([value,label])=>`<button data-action="editor-view" data-value="${value}" class="${state.view===value?'active':''}">${label}</button>`).join('')}</div></div><div class="editor-content-area${state.view==='split'?' split':''}">${state.view!=='preview'?`<textarea id="editor-content" maxlength="200000" aria-label="笔记正文" placeholder="写下刚学到的内容、例题，或还没想明白的地方。&#10;&#10;上方工具栏可以添加标题、加粗、引用和表格。">${esc(edit.content)}</textarea>`:''}${state.view!=='edit'?`<div class="editor-preview markdown" id="editor-preview">${markdown(edit.content)||'<p class="muted">在编辑区写下内容，这里会显示排版效果。</p>'}</div>`:''}</div><div class="editor-footer"><span>使用工具栏排版 · 支持 Markdown</span><span id="editor-count">${edit.content.length.toLocaleString()} 字符 · Ctrl / ⌘ S 保存</span></div></div><aside class="editor-side"><section class="editor-side-section"><h3>关联概念<button class="icon-button" data-action="add-concept" aria-label="新建概念">${icon('plus')}</button></h3><div class="editor-concept-list">${state.data.concepts.map(item=>`<label class="check-item"><input type="checkbox" data-editor-concept="${esc(item.id)}"${edit.conceptIds.includes(item.id)?' checked':''}><span>${esc(item.name)}</span></label>`).join('')||'<p>先创建概念，再为笔记添加关联。</p>'}</div></section><section class="editor-side-section"><h3>留下一个疑问<button class="icon-button" data-action="editor-question" aria-label="添加疑问">${icon('plus')}</button></h3><div id="editor-questions">${renderEditorQuestions()}</div><button class="text-link" data-action="editor-question">${icon('plus')}添加疑问</button></section><section class="editor-side-section"><h3>来源与资料</h3>${edit.sourceIds.map(id=>`<button class="source-link text-link" data-action="source" data-id="${esc(id)}">${icon('link')}${esc(state.sources.get(id)?.name||'查看来源附件')}</button>`).join('')||'<p>可以在正文中添加原文链接。导入资料后，原文件会保留。</p>'}</section><section class="editor-side-section"><h3>需要整理思路？</h3><p>${state.data.aiConfigured?'智能整理只提出草稿，是否采用由你确认。':'尚未连接模型。手工编辑、保存和关联概念不受影响。'}</p><button class="button small" data-action="organize-editor">${icon('spark')}生成整理草稿</button></section></aside></div></div>`;
}
function renderEditorQuestions() {return state.editor.questions.map((q,index)=>`<div class="mini-question"><p>${esc(q.text)}</p><button class="icon-button" data-action="remove-editor-question" data-index="${index}" aria-label="删除疑问">${icon('close')}</button></div>`).join('')||'<p>把不确定的地方先记下来。</p>';}
function render() {
  if(!state.data)return;const active=$('#global-search')===document.activeElement;const position=active?$('#global-search').selectionStart:null;
  let content;if(state.loading)content='<div class="loading-block"><span class="spinner" aria-label="正在加载"></span></div>';
  else if(state.routeError)content=`<div class="error-panel"><h2>这页暂时没有打开</h2><p>${esc(state.routeError)}</p><button class="button" data-action="retry-route">${icon('refresh')}重试</button> <a class="button" href="#/home" data-nav="home">返回工作台</a></div>`;
  else switch(state.route.parts[0]){case 'notes':content=renderNotes();break;case 'note':content=renderNote();break;case 'concepts':content=renderConcepts();break;case 'concept':content=renderConcept();break;case 'paths':content=renderPaths();break;case 'trash':content=renderTrash();break;case 'new':case 'edit':content=renderEditor();break;default:content=renderHome();}
  $('#app').innerHTML=shell(content);
  if(active){const input=$('#global-search');input?.focus();try{input?.setSelectionRange(position,position);}catch{}}
}
async function loadRoute() {
  if(!state.auth?.authenticated||!state.data)return;
  const token=++state.routeToken;state.route=routeFromHash();state.lastHash=location.hash;state.routeError='';state.mobileNav=false;const section=state.route.parts[0];
  state.loading=['note','edit','concept','notes','trash'].includes(section);render();
  try{
    if(section==='notes'){const params=new URLSearchParams();for(const key of ['q','course','status'])if(state.route.params.get(key))params.set(key,state.route.params.get(key));const result=await api(`/api/notes?${params}`);if(token!==state.routeToken)return;state.searchNotes=sortedNotes(result);}
    else if(section==='note'||section==='edit'){const note=await api(`/api/notes/${enc(state.route.parts[1])}`);if(token!==state.routeToken)return;state.currentNote=note;await Promise.allSettled(note.sourceIds.map(async id=>{if(!state.sources.has(id))state.sources.set(id,await api(`/api/sources/${enc(id)}`));}));if(token!==state.routeToken)return;if(section==='edit')state.editor=createEditor(note);else api(`/api/notes/${enc(note.id)}/visit`,{method:'POST'}).catch(()=>{});}
    else if(section==='concept'){const result=await api(`/api/concepts/${enc(state.route.parts[1])}`);if(token!==state.routeToken)return;state.currentConcept=result;result.sources.forEach(s=>state.sources.set(s.id,s));}
    else if(section==='trash'){const result=await api('/api/notes?deleted=1');if(token!==state.routeToken)return;state.trash=result;}
    else if(section==='new'){if(!state.editor||state.editor.id)state.editor=createEditor();const id=state.route.params.get('concept');if(id&&!state.editor.conceptIds.includes(id)){state.editor.conceptIds.push(id);state.editor.course=concept(id)?.course||state.editor.course;}}
    state.loading=false;render();window.scrollTo(0,0);
  }catch(error){if(token!==state.routeToken)return;state.loading=false;state.routeError=error.message;if(error.status===401){state.auth.authenticated=false;state.editor=null;renderAuth();toast('登录状态已过期，请重新登录。',true);}else render();}
}

function showModal(type,title,body,wide=false) {
  const previous=document.activeElement;state.modal={type,previous};
  $('#modal-root').innerHTML=`<div class="modal-backdrop"><section class="modal${wide?' wide':''}" role="dialog" aria-modal="true" aria-labelledby="modal-title" tabindex="-1"><header class="modal-head"><h2 id="modal-title">${title}</h2><button class="icon-button" data-action="close-modal" aria-label="关闭对话框">${icon('close')}</button></header><div class="modal-body">${body}</div></section></div>`;
  document.body.style.overflow='hidden';requestAnimationFrame(()=>{const target=$('#modal-root [autofocus]')||$('#modal-root .modal');target?.focus();});
}
function closeModal() {if(state.modalBusy){toast('操作正在进行，请稍等片刻。');return;}const previous=state.modal?.previous;state.modal=null;$('#modal-root').innerHTML='';document.body.style.overflow='';if(previous?.isConnected)previous.focus();}
function formError(form,message) {const target=$('.form-error',form);if(target){target.textContent=message;target.scrollIntoView({block:'nearest'});}else toast(message,true);}
function modalForm(name,fields,submit='保存',extra='') {return `<form data-form="${name}"><div class="form-error" role="alert"></div>${fields}<div class="modal-footer">${extra}<button class="button" type="button" data-action="close-modal">取消</button><button class="button primary" type="submit">${submit}</button></div></form>`;}
function openCourse() {showModal('course','新建课程与主题',modalForm('course','<div class="form-field"><label for="course-name">课程名称</label><input id="course-name" name="name" maxlength="80" placeholder="例如：操作系统" autofocus required></div><div class="form-field"><label for="course-color">识别颜色</label><input id="course-color" name="color" type="color" value="#7599d4" style="height:45px;padding:5px"></div>','创建课程'));}
function openConcept(id) {
  const item=id?concept(id):null;const selectedCourse=item?.course||state.editor?.course||state.route?.params.get('course')||'';
  showModal('concept',item?'编辑概念':'新建概念',modalForm('concept',`<input type="hidden" name="id" value="${esc(id||'')}"><div class="form-field"><label for="concept-name">概念名称</label><input id="concept-name" name="name" value="${esc(item?.name||'')}" maxlength="120" placeholder="例如：最短作业优先（SJF）" autofocus required></div><div class="form-field"><label for="concept-description">用一句话说明它</label><textarea id="concept-description" name="description" maxlength="3000" placeholder="它解决什么问题？与哪些知识有关？">${esc(item?.description||'')}</textarea></div><div class="form-row"><div class="form-field"><label for="concept-course">课程</label><select id="concept-course" name="course">${courseOptions(selectedCourse)}</select></div><div class="form-field"><label for="concept-aliases">别名（可选）</label><input id="concept-aliases" name="aliases" maxlength="500" value="${esc(item?.aliases.join('，')||'')}" placeholder="用逗号分隔"></div></div>`,item?'保存概念':'创建概念'));
}
function openRelation(id) {
  if(state.data.concepts.length<2){toast('先创建至少两个概念，才能建立关系。');return;}
  const options=selected=>state.data.concepts.map(c=>`<option value="${esc(c.id)}"${c.id===selected?' selected':''}>${esc(c.name)}</option>`).join('');
  const other=state.data.concepts.find(c=>c.id!==id)?.id;
  showModal('relation','建立概念关系',`<p>给关系写下依据。前置关系表达学习依赖，文字相似本身不能作为依据。</p>${modalForm('relation',`<div class="form-row"><div class="form-field"><label for="relation-from">起点概念</label><select id="relation-from" name="from">${options(id)}</select></div><div class="form-field"><label for="relation-to">终点概念</label><select id="relation-to" name="to">${options(other)}</select></div></div><div class="form-row"><div class="form-field"><label for="relation-type">关系类型</label><select id="relation-type" name="type"><option value="related">相互相关</option><option value="prerequisite">起点是终点的前置知识</option><option value="example">起点是终点的例子</option><option value="explains">起点用于解释终点</option></select></div><div class="form-field"><label for="relation-status">确认状态</label><select id="relation-status" name="status"><option value="confirmed">已确认</option><option value="suggested">先记为建议</option></select></div></div><div class="form-field"><label for="relation-evidence">为什么关联</label><textarea id="relation-evidence" name="evidence" maxlength="3000" placeholder="说明这两个概念之间的关系，尽量指向具体知识或资料。" required></textarea></div><div class="form-field"><label for="relation-source">依据笔记（可选）</label><select id="relation-source" name="sourceNoteId"><option value="">暂不关联笔记</option>${state.data.notes.map(n=>`<option value="${esc(n.id)}">${esc(n.title)}</option>`).join('')}</select></div>`,'保存关系')}`);
}
function openPath(id) {
  const path=id?state.data.paths.find(p=>p.id===id):null;
  state.pathDraft={id:path?.id||null,title:path?.title||'',conceptIds:[...(path?.conceptIds||[])],completedIds:[...(path?.completedIds||[])]};
  if(!state.data.concepts.length){showModal('path','先创建一些概念',`<p>学习路径由已有概念组成。先整理几个概念，再安排它们的先后顺序。</p><div class="modal-footer"><button class="button primary" data-action="path-create-concept">${icon('plus')}新建概念</button></div>`);return;}
  showModal('path',path?'调整学习路径':'新建学习路径',modalForm('path',`<div class="form-field"><label for="path-title">路径名称</label><input id="path-title" name="title" maxlength="140" value="${esc(path?.title||'')}" placeholder="例如：从进程到调度算法" autofocus required></div><div class="form-field"><label>选择包含的概念</label><div class="choice-list">${state.data.concepts.map(item=>`<label class="check-item"><input type="checkbox" data-path-concept="${esc(item.id)}"${state.pathDraft.conceptIds.includes(item.id)?' checked':''}><span>${esc(item.name)} <span class="muted small">${esc(courseName(item.course))}</span></span></label>`).join('')}</div></div><div class="form-field"><label>学习顺序</label><div id="path-selection">${renderPathSelection()}</div><div class="help-text">顺序是你的学习安排，不会自动作为知识之间的因果关系。</div></div>`,path?'保存调整':'创建路径'));
}
function renderPathSelection() {const ids=state.pathDraft.conceptIds;return ids.length?`<div class="path-selection">${ids.map((id,index)=>`<div class="selected-step"><span class="step-index">${index+1}</span><span class="step-label">${esc(concept(id)?.name||'未知概念')}</span><button type="button" class="icon-button" data-action="path-move" data-index="${index}" data-direction="-1" aria-label="上移"${index===0?' disabled':''}>${icon('up')}</button><button type="button" class="icon-button" data-action="path-move" data-index="${index}" data-direction="1" aria-label="下移"${index===ids.length-1?' disabled':''}>${icon('down')}</button></div>`).join('')}</div>`:'<div class="empty-inline">选择概念后，可以在这里调整顺序。</div>';}
function openImport() {
  state.importFiles=[];
  showModal('import','导入学习资料',`<p>原文件会保留。文本与 Markdown 可直接成为笔记；文本 PDF 会尝试提取文字，图片只作为附件保存。</p>${modalForm('import',`<div class="form-field"><label for="import-course">归入课程</label><select id="import-course" name="course">${courseOptions(state.route?.params.get('course')||'')}</select></div><label class="upload-area" id="upload-area">${icon('upload')}<h3>拖到这里，或点击选择文件</h3><p>Markdown、TXT、PDF、PNG、JPG、WebP</p><p>每份不超过 10 MB，每次最多 10 份</p><input type="file" id="import-files" accept=".md,.markdown,.txt,.pdf,.png,.jpg,.jpeg,.webp" multiple aria-label="选择待导入的文件"></label><div class="upload-files" id="upload-files"></div><div class="import-progress" id="import-progress"></div><div class="help-text muted small">未提取文字的附件会建立一条待补充笔记，不会假称完成文字识别。</div>`,'开始导入')}`);
}
function chooseFiles(files) {
  const chosen=[...files];if(chosen.length>10){toast('每次最多导入 10 份资料。',true);return;}
  for(const file of chosen){if(file.size>10*1024*1024){toast(`“${file.name}”超过 10 MB，请压缩或拆分后导入。`,true);return;}if(!/\.(md|markdown|txt|pdf|png|jpe?g|webp)$/i.test(file.name)){toast(`“${file.name}”的格式暂不支持。`,true);return;}}
  state.importFiles=chosen;$('#upload-files').innerHTML=chosen.map(file=>`<div class="upload-file">${icon('file')}<span>${esc(file.name)}</span><small>${bytes(file.size)}</small></div>`).join('');
}
function fileBase64(file) {return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(new Error('无法读取这个文件，请重新选择。'));reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.readAsDataURL(file);});}
function fileMime(file) {if(file.type)return file.type;const ext=file.name.split('.').pop().toLowerCase();return ({md:'text/markdown',markdown:'text/markdown',txt:'text/plain',pdf:'application/pdf',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp'})[ext]||'application/octet-stream';}
function openSettings() {
  showModal('settings','我的学习库',`<p>整理与保存由你确认。全量导出包含版本、回收站和原始附件，适合保留个人副本。</p><div class="settings-row"><span>当前用户</span><strong>${esc(state.data.user?.name||'我的空间')}</strong></div><div class="settings-row"><span>资料环境</span><strong>${state.data.demo?'演示库 · 虚构示例':'个人学习库'}</strong></div><div class="settings-row"><span>智能整理与资料问答</span><strong>${state.data.aiConfigured?'已配置回答模型':'尚未配置回答模型'}</strong></div><section id="rag-settings" aria-live="polite">${renderRagSettings(state.data.rag)}</section><div class="modal-footer" style="justify-content:flex-start"><button class="button primary" data-action="export-all">${icon('download')}导出全部资料</button><button class="button" data-action="export-json">导出 JSON</button><button class="button quiet" data-action="logout">${icon('logout')}退出登录</button></div>`);
  refreshRagSettings();
}
function renderRagSettings(rag) {
  if(!rag)return '<p class="muted">正在读取检索状态…</p>';
  const problem=rag.lastError||rag.worker?.lastError;
  const status=!rag.configured?'未配置 · 使用关键词':problem?(rag.indexedChunks>0?'部分资料待处理':'索引暂未就绪'):rag.pendingNotes>0?'正在建立索引':rag.indexedNotes>0?'当前资料已建立索引':'等待添加资料';
  return `<div class="settings-row"><span>语义检索</span><strong>${esc(status)}</strong></div>${rag.configured?`<div class="settings-row"><span>笔记索引</span><strong>${Number(rag.indexedNotes)||0} / ${Number(rag.activeNotes)||0} 篇 · ${Number(rag.chunks)||0} 个片段</strong></div>`:''}<p class="small muted">${rag.configured?'保存后会自动更新索引。检索暂不可用时，已有笔记仍能编辑和用关键词查找。':'可先用关键词查资料；配置语义检索后，支持按相近意思寻找笔记。'}${rag.blockedNotes>0?` 有 ${Number(rag.blockedNotes)} 篇笔记未通过输入检查，请检查其中的控制字符；原文仍已保存。`:''}${!state.data.aiConfigured?' 尚未配置回答模型，目前会直接展示找到的资料。':''}</p><div class="rag-actions"><button class="button small" data-action="rag-refresh">${icon('refresh')}刷新状态</button>${rag.configured?'<button class="button small" data-action="rag-reindex">更新资料索引</button>':''}</div>`;
}
async function refreshRagSettings() {
  try{const rag=await api('/api/rag/status');state.data.rag=rag;const target=$('#rag-settings');if(target)target.innerHTML=renderRagSettings(rag);}catch(error){const target=$('#rag-settings');if(target)target.innerHTML=`<p class="muted">${esc(error.message)}</p>`;}
}
function retrievalLabel(retrieval) {
  if(!retrieval)return '';
  const mode=retrieval.mode==='hybrid'?'关键词与语义检索':'关键词检索';
  if(!retrieval.degraded)return mode;
  const reasons={EMBEDDING_NOT_CONFIGURED:'未配置语义检索',EMBEDDING_INDEX_PENDING:'部分资料尚未建立索引',EMBEDDING_QUERY_TOO_LONG:'问题较长，使用关键词查找',RAG_INPUT_REJECTED:'部分资料未通过输入检查',RAG_UNSAFE_PASSAGE_SKIPPED:'部分片段未通过显示检查',EMBEDDING_INDEX_CORRUPT:'部分索引待修复'};
  const warnings=retrieval.warnings?.length?retrieval.warnings:[retrieval.reason];
  const labels=[...new Set(warnings.map(reason=>reasons[reason]||'语义服务暂不可用'))];
  return `${mode} · ${labels.slice(0,2).join('；')}`;
}
function renderEvidence(sources) {
  return `<div class="answer-evidence">${sources.map((source,index)=>`<details class="evidence-card"><summary><span>${index+1}. ${esc(source.title)}</span><small>版本 ${Number(source.noteVersion)||1}</small></summary><p class="evidence-excerpt">${esc(source.excerpt||'')}</p><a class="text-link" href="#/note/${enc(source.id)}" data-nav="note/${enc(source.id)}">打开原笔记</a></details>`).join('')}</div>`;
}
function aiUnavailable() {showModal('ai-unavailable','智能助手尚未连接',`<div class="notice">${icon('spark')}<span>连接模型后即可使用智能整理和资料问答。</span></div><p>你现在可以正常写笔记、建立概念关联、记录疑问和学习路径。</p><div class="modal-footer"><button class="button primary" data-action="close-modal">继续使用学习库</button></div>`);}
function openAsk(noteId) {
  const note=noteId?state.data.notes.find(n=>n.id===noteId)||state.currentNote:null;
  showModal('ask',note?'围绕这条笔记提问':'向学习资料提问',`<p>${note?`将结合“${esc(note.title)}”查找资料。`:'在当前个人学习库中寻找相关内容，并保留笔记与版本依据。'} ${state.data.aiConfigured?'模型可能出错，请核对原文。':'回答模型尚未配置，本次会直接展示检索到的资料。'}</p><form data-form="ask"><input type="hidden" name="noteId" value="${esc(noteId||'')}"><div class="form-error" role="alert"></div><div class="form-field"><label for="ask-question">你想弄清楚什么</label><textarea id="ask-question" name="question" maxlength="2000" placeholder="例如：我的笔记中，等待时间和周转时间有什么区别？" autofocus required></textarea></div><div style="display:flex;justify-content:flex-end"><button type="submit" class="button primary">${icon('spark')}${state.data.aiConfigured?'查资料并回答':'检索学习资料'}</button></div></form><div id="ai-answer"></div>`,true);
}
function openOrganize(noteId,fromEditor=false) {
  if(!state.data.aiConfigured){aiUnavailable();return;}
  const note=fromEditor?state.editor:state.data.notes.find(n=>n.id===noteId)||state.currentNote;
  if(!note?.content.trim()){toast('先写下一些内容，再生成整理草稿。');return;}
  state.organizeSource=structuredClone(note);
  showModal('organize','智能整理',`<p>将当前内容发送给已配置模型，生成可编辑的建议草稿。原笔记不会自动变化。</p><div class="notice">${icon('info')}<span>草稿需要你核对来源、概念和事实后再采用。你的最新修改不会被自动覆盖。</span></div><div class="form-error" id="organize-error" role="alert"></div><div class="modal-footer"><button class="button" data-action="close-modal">取消</button><button class="button primary" data-action="run-organize">${icon('spark')}生成整理草稿</button></div>`);
}
function showAiDraft(result) {
  const draft=result.draft;state.aiDraft={...draft,base:state.organizeSource};
  showModal('ai-draft','检查整理草稿',`<div class="notice">${icon('info')}<span>这只是模型提出的草稿，尚未保存。你可以先修改，再带入编辑器继续核对。</span></div><div class="form-field"><label for="ai-draft-title">建议标题</label><input id="ai-draft-title" maxlength="240" value="${esc(draft.title||state.organizeSource.title)}"></div><div class="form-field"><label for="ai-draft-content">建议正文</label><textarea class="ai-draft-text" id="ai-draft-content">${esc(draft.content||'')}</textarea></div>${draft.concepts?.length?`<div class="form-field"><label>候选概念 · 尚未创建或关联</label><div class="rail-tags">${draft.concepts.map(name=>`<span class="tag">${esc(name)}</span>`).join('')}</div></div>`:''}<div class="modal-footer"><button class="button" data-action="ai-draft-new">另存为新笔记</button><button class="button primary" data-action="ai-draft-apply">采用到编辑器</button></div>`,true);
}
function enterEditor(editor) {state.editor=editor;state.editor.dirty=true;state.view='edit';const path=editor.id?`edit/${enc(editor.id)}`:'new';history.pushState(null,'',`#/${path}`);state.route=routeFromHash();state.lastHash=location.hash;state.loading=false;state.routeError='';closeModal();render();window.scrollTo(0,0);}
function adoptAiDraft(asNew) {
  const saved=state.aiDraft;const title=$('#ai-draft-title').value.trim();const content=$('#ai-draft-content').value;if(!title){toast('请给笔记填写一个标题。',true);return;}
  const editor=asNew?createEditor():createEditor(saved.base);editor.title=title;editor.content=content;editor.course=saved.base.course||'';editor.sourceIds=[...(saved.base.sourceIds||[])];
  const suggestions=(saved.questions||[]).map(q=>typeof q==='string'?q:q.text).filter(Boolean);
  for(const text of suggestions)if(!editor.questions.some(q=>q.text===text))editor.questions.push({id:crypto.randomUUID(),text,resolved:false});
  state.aiDraft=null;enterEditor(editor);toast('草稿已带入编辑器，检查后点击“保存笔记”。');
}
function markDirty() {if(!state.editor)return;state.editor.dirty=true;state.editor.changeSerial=(state.editor.changeSerial||0)+1;const indicator=$('#save-indicator');if(indicator)indicator.textContent='有未保存修改';const count=$('#editor-count');if(count)count.textContent=`${state.editor.content.length.toLocaleString()} 字符 · Ctrl / ⌘ S 保存`;}
function editorFormat(type) {
  if(state.view==='preview'){state.view='edit';render();}
  const textarea=$('#editor-content');if(!textarea)return;
  const start=textarea.selectionStart,end=textarea.selectionEnd,selected=textarea.value.slice(start,end);let insertion='';let selectStart=start,selectEnd=end;
  if(type==='bold'){insertion=`**${selected||'重点内容'}**`;selectStart=start+2;selectEnd=start+insertion.length-2;}
  if(type==='italic'){insertion=`*${selected||'强调内容'}*`;selectStart=start+1;selectEnd=start+insertion.length-1;}
  if(type==='heading')insertion=`${start>0&&textarea.value[start-1]!=='\n'?'\n':''}## ${selected||'小标题'}\n`;
  if(type==='list')insertion=`${start>0&&textarea.value[start-1]!=='\n'?'\n':''}${(selected||'第一点\n第二点').split('\n').map(line=>`- ${line}`).join('\n')}\n`;
  if(type==='quote')insertion=`${start>0&&textarea.value[start-1]!=='\n'?'\n':''}${(selected||'引用原文，并写明来源').split('\n').map(line=>`> ${line}`).join('\n')}\n`;
  if(type==='code')insertion=`\n\n\x60\x60\x60\n${selected||'在这里粘贴代码'}\n\x60\x60\x60\n\n`;
  if(type==='table')insertion='\n\n| 项目 | 内容 |\n| --- | --- |\n| 第一项 | 填写内容 |\n| 第二项 | 填写内容 |\n\n';
  if(type==='link'){
    state.linkSelection={start,end};showModal('editor-link','插入原文链接',modalForm('editor-link',`<div class="form-field"><label for="link-label">显示文字</label><input name="label" id="link-label" value="${esc(selected)}" placeholder="例如：教材原文" autofocus required></div><div class="form-field"><label for="link-url">链接地址</label><input name="url" id="link-url" type="url" placeholder="https://…" required></div>`,'插入链接'));return;
  }
  textarea.setRangeText(insertion,start,end,'end');state.editor.content=textarea.value;markDirty();textarea.focus();if(type==='bold'||type==='italic')textarea.setSelectionRange(selectStart,selectEnd);if(state.view==='split')$('#editor-preview').innerHTML=markdown(state.editor.content);
}
async function saveEditor(button) {
  if(!state.editor||state.saving)return;const editor=state.editor;editor.title=editor.title.trim();if(!editor.title){toast('先给笔记起个名字。',true);$('#editor-title')?.focus();return;}
  const snapshot=structuredClone(editor);const serial=editor.changeSerial||0;state.saving=true;if(button)button.disabled=true;
  try{
    const body={title:snapshot.title,content:snapshot.content,course:snapshot.course,status:snapshot.status,type:snapshot.type,conceptIds:snapshot.conceptIds,sourceIds:snapshot.sourceIds,questions:snapshot.questions,favorite:snapshot.favorite,...(snapshot.id?{version:snapshot.version}:{})};
    const note=await api(snapshot.id?`/api/notes/${enc(snapshot.id)}`:'/api/notes',{method:snapshot.id?'PUT':'POST',body});
    await refreshData();
    if(state.editor===editor && (editor.changeSerial||0)!==serial){editor.id=note.id;editor.version=note.version;editor.dirty=true;render();toast('已保存刚才的版本；后续修改仍保留在编辑器中。');return;}
    if(state.editor===editor){editor.dirty=false;state.editor=null;toast('笔记已保存。');navigate(`note/${enc(note.id)}`);}
    else toast('笔记已保存。');
  }catch(error){if(error.status===409&&error.data?.current)showConflict(snapshot,error.data.current);else toast(error.message,true);}
  finally{state.saving=false;if(button?.isConnected)button.disabled=false;}
}
function showConflict(local,current) {
  state.conflict={local,current};
  showModal('conflict','这条笔记已有更新',`<div class="notice warning">${icon('warning')}<span>服务器目前是版本 ${current.version}，你的编辑基于版本 ${local.version}。为了保护修改，没有自动覆盖。</span></div><div class="conflict-grid"><div><h3>服务器最新内容</h3><pre>${esc(current.content)}</pre></div><div><h3>你正在编辑的内容</h3><pre>${esc(state.editor?.content||local.content)}</pre></div></div><p class="small muted">你可以保留自己的内容继续合并，或明确采用自己的内容覆盖最新版本。保存仍会再次检查版本。</p><div class="modal-footer"><button class="button" data-action="conflict-copy-new">我的内容另存一篇</button><button class="button" data-action="conflict-load-current">载入服务器版本</button><button class="button primary" data-action="conflict-keep-local">基于最新版本继续编辑</button></div>`,true);
}
async function openRevisions(id) {
  showModal('revisions','笔记历史版本','<div class="loading-block"><span class="spinner"></span></div>');
  try{const list=await api(`/api/notes/${enc(id)}/revisions`);state.revisions=list;state.revisionsNoteId=id;if(state.modal?.type!=='revisions')return;showModal('revisions','笔记历史版本',`<p>恢复版本会保留历史记录，并形成新的当前版本。</p><div class="revision-list">${list.map(revision=>`<div class="revision-item"><div><h3>版本 ${revision.version} · ${esc(revision.title)}</h3><p>${dateTime(revision.createdAt)}</p></div><div class="revision-actions"><button class="button small" data-action="preview-revision" data-id="${esc(revision.id)}">查看</button><button class="button small" data-action="restore-revision" data-id="${esc(revision.id)}">恢复</button></div></div>`).join('')||'<p class="empty-inline">暂时还没有可查看的历史版本。</p>'}</div>`);}catch(error){closeModal();toast(error.message,true);}
}
async function openSource(id) {
  showModal('source','来源资料','<div class="loading-block"><span class="spinner"></span></div>');
  try{let source=state.sources.get(id);if(!source){source=await api(`/api/sources/${enc(id)}`);state.sources.set(id,source);}if(state.modal?.type!=='source')return;showModal('source',esc(source.name),`<div class="source-meta"><span>${esc(source.mime)}</span><span>${bytes(source.size)}</span><span>${dateTime(source.createdAt)}</span></div>${source.extractionStatus==='attachment'?`<div class="notice">${icon('info')}<span>已保存原始附件，尚未提取文字。图片不会被标记为已完成识别。</span></div>`:source.extractionStatus==='failed'?`<div class="notice warning">${icon('warning')}<span>原文件已保留，文字提取未成功。请查看附件，或手工补充笔记。</span></div>`:''}${source.textPreview?`<div class="source-preview-text">${esc(source.textPreview)}</div>`:'<p>这里保留原始文件，可下载查看。</p>'}<div class="modal-footer"><a class="button primary" href="/api/sources/${enc(id)}/download" download>${icon('download')}下载原始资料</a></div>`,true);}catch(error){closeModal();toast(error.message,true);}
}
function openQuestion(noteId=null) {showModal('question','记下一个疑问',modalForm('question',`<input type="hidden" name="noteId" value="${esc(noteId||'')}"><div class="form-field"><label for="question-text">还没弄清楚什么</label><textarea id="question-text" name="text" maxlength="2000" placeholder="把具体的问题写下来，下次接着找答案。" autofocus required></textarea></div>`,'保存疑问'));}
async function updateNote(note,changes) {const updated=await api(`/api/notes/${enc(note.id)}`,{method:'PUT',body:{title:note.title,content:note.content,course:note.course,status:note.status,type:note.type,conceptIds:note.conceptIds,sourceIds:note.sourceIds,questions:note.questions,favorite:note.favorite,...changes,version:note.version}});await refreshData();if(state.currentNote?.id===updated.id)state.currentNote=updated;return updated;}
async function refreshCurrent() {await refreshData();if(state.editor){render();return;}await loadRoute();}
function download(url,name) {const link=document.createElement('a');link.href=url;link.download=name||'';document.body.append(link);link.click();link.remove();}

async function handleAction(button) {
  const action=button.dataset.action,id=button.dataset.id;
  switch(action){
    case 'reload':location.reload();return;
    case 'retry-route':await loadRoute();return;
    case 'toggle-nav':state.mobileNav=!state.mobileNav;$('.app-shell').classList.toggle('nav-open',state.mobileNav);return;
    case 'close-nav':state.mobileNav=false;$('.app-shell').classList.remove('nav-open');return;
    case 'close-modal':closeModal();return;
    case 'new-note':navigate(`new${state.route?.params.get('course')?`?course=${enc(state.route.params.get('course'))}`:''}`);return;
    case 'new-note-concept':navigate(`new?concept=${enc(id)}`);return;
    case 'new-note-current-concept':navigate(`new?concept=${enc(state.currentConcept.concept.id)}`);return;
    case 'home-filter':state.homeFilter=button.dataset.value;render();return;
    case 'note-filter':{const params=new URLSearchParams(state.route.params);if(button.dataset.value)params.set('status',button.dataset.value);else params.delete('status');navigate(`notes?${params}`);return;}
    case 'add-course':openCourse();return;
    case 'add-concept':openConcept();return;
    case 'edit-concept':openConcept(id);return;
    case 'add-relation':openRelation(id);return;
    case 'confirm-relation':await api(`/api/relations/${enc(id)}`,{method:'PUT',body:{status:'confirmed'}});await refreshCurrent();toast('概念关系已确认。');return;
    case 'delete-relation':if(window.confirm('确定删除这条概念关系？笔记和概念本身会保留。')){await api(`/api/relations/${enc(id)}`,{method:'DELETE'});await refreshCurrent();toast('关系已删除。');}return;
    case 'add-path':openPath();return;
    case 'edit-path':openPath(id);return;
    case 'path-create-concept':closeModal();openConcept();return;
    case 'path-move':{const index=Number(button.dataset.index),target=index+Number(button.dataset.direction),list=state.pathDraft.conceptIds;if(target>=0&&target<list.length){[list[index],list[target]]=[list[target],list[index]];$('#path-selection').innerHTML=renderPathSelection();}return;}
    case 'delete-path':if(window.confirm('确定删除这条学习路径？相关概念和笔记会保留。')){await api(`/api/paths/${enc(id)}`,{method:'DELETE'});await refreshCurrent();toast('学习路径已删除。');}return;
    case 'toggle-path-step':{const path=state.data.paths.find(p=>p.id===id),conceptId=button.dataset.concept;const done=path.completedIds.includes(conceptId);const completedIds=done?path.completedIds.filter(x=>x!==conceptId):[...path.completedIds,conceptId];await api(`/api/paths/${enc(id)}`,{method:'PUT',body:{completedIds}});await refreshCurrent();toast(done?'已撤销完成标记。':'已记录你确认的完成状态。');return;}
    case 'favorite':{const note=state.currentNote?.id===id?state.currentNote:state.data.notes.find(n=>n.id===id);if(!note)return;await updateNote(note,{favorite:!note.favorite});if(state.route.parts[0]==='notes')state.searchNotes=state.searchNotes.map(n=>n.id===id?state.data.notes.find(x=>x.id===id):n);render();toast(note.favorite?'已取消收藏。':'已收藏笔记。');return;}
    case 'delete-note':{const note=state.currentNote?.id===id?state.currentNote:state.data.notes.find(n=>n.id===id);if(!window.confirm(`将“${note.title}”移入回收站？之后可以恢复。`))return;await api(`/api/notes/${enc(id)}`,{method:'DELETE',body:{version:note.version}});await refreshData();toast('已移入回收站。');navigate('notes');return;}
    case 'restore-note':await api(`/api/notes/${enc(id)}/restore`,{method:'POST'});await refreshCurrent();toast('笔记已恢复。');return;
    case 'save-note':await saveEditor(button);return;
    case 'cancel-edit':navigate(state.editor?.id?`note/${enc(state.editor.id)}`:'notes');return;
    case 'format':editorFormat(button.dataset.format);return;
    case 'editor-view':state.view=button.dataset.value;render();return;
    case 'editor-question':openQuestion();return;
    case 'remove-editor-question':state.editor.questions.splice(Number(button.dataset.index),1);markDirty();$('#editor-questions').innerHTML=renderEditorQuestions();return;
    case 'add-note-question':openQuestion(id);return;
    case 'toggle-question':{const note=state.currentNote;await updateNote(note,{questions:note.questions.map(q=>q.id===button.dataset.question?{...q,resolved:!q.resolved}:q)});render();return;}
    case 'revisions':await openRevisions(id);return;
    case 'preview-revision':{const revision=state.revisions.find(r=>r.id===id);showModal('revision-preview',`版本 ${revision.version} · ${esc(revision.title)}`,`<p>${dateTime(revision.createdAt)}</p><div class="revision-preview"><div class="markdown">${markdown(revision.content)}</div></div><div class="modal-footer"><button class="button" data-action="revisions" data-id="${esc(state.revisionsNoteId)}">返回版本列表</button><button class="button primary" data-action="restore-revision" data-id="${esc(id)}">恢复此版本</button></div>`,true);return;}
    case 'restore-revision':{const note=state.currentNote?.id===state.revisionsNoteId?state.currentNote:state.data.notes.find(n=>n.id===state.revisionsNoteId);if(!window.confirm('确定恢复这个历史版本？当前内容仍会保留在版本记录中。'))return;await api(`/api/notes/${enc(note.id)}/revisions/${enc(id)}/restore`,{method:'POST',body:{version:note.version}});closeModal();await refreshCurrent();toast('历史版本已恢复，并生成新的当前版本。');return;}
    case 'conflict-copy-new':{const editor=structuredClone(state.editor||state.conflict.local);editor.id=null;editor.version=null;editor.title=`${editor.title}（副本）`;state.conflict=null;enterEditor(editor);return;}
    case 'conflict-load-current':if(window.confirm('确定载入服务器版本？当前未保存的编辑会被替换。')){state.editor=createEditor(state.conflict.current);state.currentNote=state.conflict.current;state.conflict=null;closeModal();render();}return;
    case 'conflict-keep-local':state.editor.version=state.conflict.current.version;markDirty();state.conflict=null;closeModal();render();toast('已更新版本依据。核对内容后再次保存。');return;
    case 'import':openImport();return;
    case 'source':await openSource(id);return;
    case 'settings':openSettings();return;
    case 'rag-refresh':await refreshRagSettings();return;
    case 'rag-reindex':button.disabled=true;try{await api('/api/rag/reindex',{method:'POST'});toast('索引更新已排队，稍后刷新可查看进度。');await refreshRagSettings();}finally{if(button.isConnected)button.disabled=false;}return;
    case 'export-all':download('/api/export?format=zip','lajiao-learning-library.zip');toast('正在下载全库资料，包含附件、版本和回收站。');return;
    case 'export-json':download('/api/export','lajiao-learning-library.json');return;
    case 'logout':if(state.editor?.dirty&&!window.confirm('仍有未保存修改，确定退出登录吗？'))return;await api('/api/logout',{method:'POST'});state.editor=null;closeModal();state.auth=await api('/api/auth/status');state.data=null;renderAuth();return;
    case 'ask':openAsk(id);return;
    case 'organize':openOrganize(id);return;
    case 'organize-editor':openOrganize(null,true);return;
    case 'run-organize':{state.modalBusy=true;button.disabled=true;button.innerHTML=`<span class="spinner"></span>正在整理…`;try{const note=state.organizeSource;const result=await api('/api/ai/organize',{method:'POST',body:{text:note.content,course:note.course,...(note.id?{noteId:note.id,version:note.version}:{})}});state.modalBusy=false;showAiDraft(result);}catch(error){state.modalBusy=false;const target=$('#organize-error');if(target)target.textContent=error.message;if(button.isConnected){button.disabled=false;button.innerHTML=`${icon('spark')}重新生成`;}}return;}
    case 'ai-draft-new':adoptAiDraft(true);return;
    case 'ai-draft-apply':adoptAiDraft(false);return;
    default:return;
  }
}

async function handleForm(form) {
  const type=form.dataset.form;const fields=new FormData(form);const submit=$('[type="submit"]',form);const previous=submit?.innerHTML;
  if(submit)submit.disabled=true;$('.form-error',form)?.replaceChildren();
  try{
    if(type==='auth'){
      const setup=state.auth.needsSetup;await api(setup?'/api/setup':'/api/login',{method:'POST',body:setup?{name:fields.get('name').trim(),setupToken:fields.get('setupToken'),password:fields.get('password')}:{password:fields.get('password')}});state.auth=await api('/api/auth/status');await refreshData();await loadRoute();return;
    }
    if(type==='course'){
      const result=await api('/api/courses',{method:'POST',body:{name:fields.get('name').trim(),color:fields.get('color')}});if(state.editor){state.editor.course=result.id;markDirty();}closeModal();await refreshCurrent();toast('课程已创建。');return;
    }
    if(type==='concept'){
      const id=fields.get('id');const body={name:fields.get('name').trim(),description:fields.get('description').trim(),course:fields.get('course'),aliases:fields.get('aliases').split(/[,，;；]/).map(s=>s.trim()).filter(Boolean)};
      if(!body.name)throw new Error('请填写概念名称。');const item=await api(id?`/api/concepts/${enc(id)}`:'/api/concepts',{method:id?'PUT':'POST',body});if(state.editor&&!state.editor.conceptIds.includes(item.id)){state.editor.conceptIds.push(item.id);markDirty();}closeModal();await refreshCurrent();toast(id?'概念已更新。':'概念已创建。');return;
    }
    if(type==='relation'){
      const body={from:fields.get('from'),to:fields.get('to'),type:fields.get('type'),status:fields.get('status'),evidence:fields.get('evidence').trim(),...(fields.get('sourceNoteId')?{sourceNoteId:fields.get('sourceNoteId')}:{})};
      if(body.from===body.to)throw new Error('请选择两个不同的概念。');if(!body.evidence)throw new Error('请补充这条关系的依据。');await api('/api/relations',{method:'POST',body});closeModal();await refreshCurrent();toast('概念关系已保存。');return;
    }
    if(type==='path'){
      const path=state.pathDraft;const title=fields.get('title').trim();if(!title)throw new Error('请填写路径名称。');if(!path.conceptIds.length)throw new Error('至少选择一个概念。');await api(path.id?`/api/paths/${enc(path.id)}`:'/api/paths',{method:path.id?'PUT':'POST',body:{title,conceptIds:path.conceptIds,...(path.id?{completedIds:path.completedIds.filter(id=>path.conceptIds.includes(id))}:{})}});closeModal();await refreshCurrent();toast('学习路径已保存。');return;
    }
    if(type==='question'){
      const text=fields.get('text').trim();if(!text)throw new Error('请写下你的具体问题。');const question={id:crypto.randomUUID(),text,resolved:false};const noteId=fields.get('noteId');
      if(noteId){const note=state.currentNote?.id===noteId?state.currentNote:state.data.notes.find(n=>n.id===noteId);await updateNote(note,{questions:[...note.questions,question]});}else{state.editor.questions.push(question);markDirty();}closeModal();render();toast('疑问已记下。');return;
    }
    if(type==='editor-link'){
      const url=safeUrl(fields.get('url'));if(!url||!/^https?:/.test(url))throw new Error('请输入有效的 HTTP 或 HTTPS 链接。');const label=fields.get('label').replace(/[\[\]]/g,'').trim();const {start,end}=state.linkSelection;const text=`[${label}](${url.replace(/\(/g,'%28').replace(/\)/g,'%29')})`;state.editor.content=state.editor.content.slice(0,start)+text+state.editor.content.slice(end);markDirty();closeModal();render();$('#editor-content')?.focus();return;
    }
    if(type==='ask'){
      const question=fields.get('question').trim();if(!question)throw new Error('请先输入问题。');$('#ai-answer').innerHTML='<div class="loading-block"><span class="spinner"></span></div>';state.modalBusy=true;
      const result=await api(state.data.aiConfigured?'/api/ai/ask':'/api/rag/search',{method:'POST',body:{question,...(fields.get('noteId')?{noteId:fields.get('noteId')}:{})}});state.modalBusy=false;
      const sources=result.sources||(result.hits||[]).map(hit=>({id:hit.noteId,title:hit.title,noteVersion:hit.noteVersion,excerpt:hit.text}));
      const answer=result.answer||(sources.length?'找到以下相关资料，可展开查看片段。':'没有找到相关资料，请补充笔记或换一种说法。');
      $('#ai-answer').innerHTML=`<div class="ai-answer"><p class="small muted">${esc(retrievalLabel(result.retrieval||result))}</p><div class="markdown">${markdown(answer)}</div>${renderEvidence(sources)}<p class="small muted" style="margin-top:14px">${sources.length?'引用片段对应检索时的笔记版本，打开原文可继续核对。':'现有资料不足，本次没有库内引用。'}</p></div>`;return;
    }
    if(type==='import'){
      if(!state.importFiles.length)throw new Error('请选择至少一份资料。');state.modalBusy=true;const courseId=fields.get('course');const results=[];let failures=0;const warnings=[];const files=[...state.importFiles];
      for(let index=0;index<files.length;index++){
        const file=files[index];$('#import-progress').textContent=`正在导入 ${index+1} / ${files.length}：${file.name}`;
        try{
          const result=await api('/api/import',{method:'POST',body:{name:file.name,mime:fileMime(file),contentBase64:await fileBase64(file),course:courseId}});state.sources.set(result.source.id,result.source);
          if(!result.note){result.note=await api('/api/notes',{method:'POST',body:{title:file.name.replace(/\.[^.]+$/,''),content:'## 原始资料\n\n原文件已作为附件保存，可从右侧「来源与资料」下载查看。尚未提取文字，请在这里补充自己的记录。\n\n## 我的笔记\n\n',course:courseId,status:'draft',type:'note',sourceIds:[result.source.id],conceptIds:[],questions:[]}});}
          results.push(result);for(const warning of result.warnings||[])warnings.push(`${file.name}：${warning}`);
        }catch(error){failures++;warnings.push(`${file.name}：${error.message}`);}
      }
      state.modalBusy=false;await refreshData();render();
      showModal('import-complete','资料导入结果',`${results.length?`<div class="notice success">${icon('check')}<span>成功导入 ${results.length} 份资料${failures?`，${failures} 份未成功`:''}。</span></div>`:'<div class="notice warning">'+icon('warning')+'<span>本次资料未能成功导入，请查看下方原因。</span></div>'}${results.map(result=>`<div class="revision-item"><div><h3>${esc(result.source.name)}</h3><p>${result.source.extractionStatus==='text'?'已提取文字并保留原文':'已保存原文件，笔记等待手工补充'}</p></div><a class="button small" href="#/note/${enc(result.note.id)}" data-nav="note/${enc(result.note.id)}">查看笔记</a></div>`).join('')}${warnings.length?`<div class="notice warning" style="margin-top:18px"><div>${warnings.map(w=>`<p style="margin:3px 0">${esc(w)}</p>`).join('')}</div></div>`:''}<div class="modal-footer"><button class="button primary" data-action="close-modal">完成</button></div>`,true);return;
    }
  }catch(error){state.modalBusy=false;if(type==='ask'&&$('#ai-answer'))$('#ai-answer').innerHTML='';if(error.status===409){toast('笔记已有其他更新，本次修改未覆盖服务器内容，请重新打开后再操作。',true);}formError(form,error.message);}
  finally{state.modalBusy=false;if(submit?.isConnected){submit.disabled=false;submit.innerHTML=previous;}}
}

let searchTimer;
document.addEventListener('click',async event=>{
  const nav=event.target.closest('[data-nav]');if(nav){event.preventDefault();if(state.modalBusy)return;const path=nav.dataset.nav;closeModal();navigate(path);return;}
  const button=event.target.closest('[data-action]');if(!button||button.disabled)return;event.preventDefault();
  const action=button.dataset.action;const immediate=new Set(['save-note','run-organize','close-modal','reload']);if(!immediate.has(action))button.disabled=true;
  try{await handleAction(button);}catch(error){toast(error.message,true);if(error.status===409&&!state.editor){closeModal();await refreshCurrent().catch(()=>{});}}finally{if(button.isConnected&&!state.saving)button.disabled=false;}
});
document.addEventListener('submit',event=>{const form=event.target.closest('form[data-form]');if(!form)return;event.preventDefault();handleForm(form);});
document.addEventListener('input',event=>{
  const target=event.target;
  if(target.id==='global-search'){
    clearTimeout(searchTimer);const value=target.value;searchTimer=setTimeout(()=>{if(state.editor?.dirty)return;const params=new URLSearchParams(state.route?.params);if(value.trim())params.set('q',value.trim());else params.delete('q');params.delete('status');navigate(`notes?${params}`);},350);return;
  }
  if(target.id==='editor-title'){state.editor.title=target.value;markDirty();}
  if(target.id==='editor-content'){state.editor.content=target.value;markDirty();if(state.view==='split')$('#editor-preview').innerHTML=markdown(target.value);}
});
document.addEventListener('change',event=>{
  const target=event.target;
  if(target.id==='notes-course-filter'||target.id==='concept-course-filter'){const params=new URLSearchParams(state.route.params);if(target.value)params.set('course',target.value);else params.delete('course');navigate(`${target.id==='concept-course-filter'?'concepts':'notes'}?${params}`);}
  if(target.id==='editor-course'){state.editor.course=target.value;markDirty();}
  if(target.id==='editor-status'){state.editor.status=target.value;markDirty();}
  if(target.id==='editor-type'){state.editor.type=target.value;markDirty();}
  if(target.dataset.editorConcept){const id=target.dataset.editorConcept;state.editor.conceptIds=target.checked?[...new Set([...state.editor.conceptIds,id])]:state.editor.conceptIds.filter(x=>x!==id);markDirty();}
  if(target.dataset.pathConcept){const id=target.dataset.pathConcept;state.pathDraft.conceptIds=target.checked?[...new Set([...state.pathDraft.conceptIds,id])]:state.pathDraft.conceptIds.filter(x=>x!==id);$('#path-selection').innerHTML=renderPathSelection();}
  if(target.id==='import-files')chooseFiles(target.files);
});
document.addEventListener('dragover',event=>{const area=event.target.closest('#upload-area');if(area){event.preventDefault();area.classList.add('dragging');}});
document.addEventListener('dragleave',event=>{event.target.closest('#upload-area')?.classList.remove('dragging');});
document.addEventListener('drop',event=>{const area=event.target.closest('#upload-area');if(area){event.preventDefault();area.classList.remove('dragging');chooseFiles(event.dataTransfer.files);}});
document.addEventListener('keydown',event=>{
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'){event.preventDefault();$('#global-search')?.focus();return;}
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'&&state.editor){event.preventDefault();saveEditor($('[data-action="save-note"]'));return;}
  if(event.key==='Escape'){if(state.modal)closeModal();else if(state.mobileNav){state.mobileNav=false;$('.app-shell')?.classList.remove('nav-open');}return;}
  if(event.key==='Tab'&&state.modal){const items=$$('#modal-root button:not([disabled]),#modal-root input:not([type="hidden"]):not([disabled]),#modal-root select:not([disabled]),#modal-root textarea:not([disabled]),#modal-root a[href]');const first=items[0],last=items[items.length-1];if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}}
});
window.addEventListener('hashchange',()=>{
  if(!state.auth?.authenticated)return;
  if(state.editor?.dirty&&!state.allowRoute){if(!window.confirm('这条笔记还有未保存的修改。确定离开吗？')){history.replaceState(null,'',state.lastHash||'#/home');return;}state.editor=null;}
  state.allowRoute=false;loadRoute();
});
window.addEventListener('beforeunload',event=>{if(state.editor?.dirty||state.saving){event.preventDefault();event.returnValue='';}});
init();
