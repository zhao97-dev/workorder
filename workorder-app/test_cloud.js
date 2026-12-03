// jsdom 回归测试：验证云端版本的核心数据层与渲染流程无报错
// 用法: NODE_PATH=.../node_modules node test_cloud.js
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf-8');

// ---- 内存版 WorkBuddy Cloud SDK mock（内联注入，避免联网） ----
const mockJs = `
(function(){
  const STORE = {}; const PROFILES = {}; const INVITES = {};
  window.__STORE = STORE; window.__PROFILES = PROFILES; window.__INVITES = INVITES;
  function makeChain(table){
    const chain={table,_op:null,_eqs:[],_rows:null,_set:null};
    chain.select=function(){chain._op='select';return chain;};
    chain.eq=function(col,val){(chain._eqs=chain._eqs||[]).push([col,val]);return chain;};
    chain.order=function(){return chain;};
    chain.insert=function(rows){chain._rows=rows;chain._op='insert';return chain;};
    chain.upsert=function(rows){chain._rows=rows;chain._op='upsert';return chain;};
    chain.update=function(obj){chain._set=obj;chain._op='update';return chain;};
    chain.delete=function(){chain._op='delete';return chain;};
    chain.then=function(res,rej){
      let data=null,error=null;
      const store=(table==='profiles')?PROFILES:(table==='member_invites')?INVITES:STORE;
      const keyOf=(r)=>(table==='member_invites')?(r.phone||r.id):(r.id);
      if(chain._op==='select'){
        let rows=Object.values(store);
        chain._eqs.forEach(([c,v])=>{rows=rows.filter(r=>{if(c==='type')return r.type===v;if(c==='id')return r.id===v;if(c==='phone')return r.phone===v;return true;});});
        data=rows;
      }else if(chain._op==='upsert'||chain._op==='insert'){
        (chain._rows||[]).forEach(r=>{store[keyOf(r)]=Object.assign(store[keyOf(r)]||{},r);});data=chain._rows;
      }else if(chain._op==='update'){
        const ids=chain._eqs.filter(e=>e[0]==='id').map(e=>e[1]);
        ids.forEach(id=>{if(store[id])store[id]=Object.assign(store[id],chain._set,{id});});data=ids;
      }else if(chain._op==='delete'){
        const ids=chain._eqs.filter(e=>e[0]==='id').map(e=>e[1]);
        ids.forEach(id=>{delete store[id];});data=ids;
      }
      return Promise.resolve({data,error}).then(res,rej);
    };
    return chain;
  }
  let SESSION={user:{id:'u_test',name:'赵宇'}};
  const PASSWORDS={};   // 模拟：手机号 -> 密码（signup 时设置）
  window.__PASSWORDS=PASSWORDS;
  window.__setSession=function(s){SESSION=s;};
  const cloud={
    auth:{
      signInWithOAuth:()=>Promise.resolve({data:{url:'https://mock/login'},error:null}),
      handleWorkBuddyCallback:()=>Promise.resolve({data:{user:{id:'u_test',name:'赵宇'}},error:null}),
      getSession:()=>Promise.resolve({data:SESSION,error:null}),
      sendOtp:()=>Promise.resolve({data:{verificationId:'v1',isExistingUser:false},error:null}),
      verifyOtp:(params)=>{
        window.__lastVerify=params;
        if(params&&params.password&&params.isExistingUser===false){ PASSWORDS[params.phone]=params.password; }
        return Promise.resolve({data:{session:{user:{id:'u_test',name:'赵宇',phone:params&&params.phone}}},error:null});
      },
      signInWithPassword:(creds)=>{
        window.__lastPwd=creds;
        const ok = creds&&PASSWORDS[creds.phone]&&PASSWORDS[creds.phone]===creds.password;
        if(ok) return Promise.resolve({data:{session:{user:{id:'u_pwd',name:'密码用户',phone:creds.phone}}},error:null});
        return Promise.resolve({data:null,error:{message:'invalid_grant'}});
      },
      signOut:()=>Promise.resolve({error:null})
    },
    database:{
      from:(table)=>makeChain(table),
      rpc:(fn,opts)=>{
        if(fn==='ensure_profile'){
          const id=(SESSION&&SESSION.user&&SESSION.user.id)||'anon';
          const phone=(SESSION&&SESSION.user&&SESSION.user.phone)||(opts&&opts.p_phone)||'';
          let prof=PROFILES[id];
          if(!prof){
            const inv=INVITES[phone];   // 模拟 DB：按手机号匹配预注册名单
            const role=inv?inv.role:(Object.keys(PROFILES).length===0?'管理员':'业务');
            const name=inv?inv.name:((opts&&opts.p_name)||'赵宇');
            prof={id,name,role};PROFILES[id]=prof;
          }
          window.__lastEnsure=opts;
          return Promise.resolve({data:prof,error:null});
        }
        if(fn==='check_no_unique'){
          // 模拟云端 SECURITY DEFINER 查重：看全量 STORE
          const {p_type,p_col,p_val,p_exclude_id}=opts||{};
          let hit=null;
          Object.values(STORE).forEach(r=>{
            if(r.type===p_type && r.id!==p_exclude_id && ((r.data||{})[p_col])===p_val && p_val) hit={id:r.id,owner_name:r.owner_name};
          });
          return Promise.resolve({data:hit?[hit]:[],error:null});
        }
        return Promise.resolve({data:null,error:null});
      }
    }
  };
  window.WorkBuddyCloud={createWorkBuddyCloud:()=>cloud};
})();
`;

// 用内联 mock 替换云端 SDK 的 <script src>，保留其余（xlsx/mammoth 不加载也无妨，测试不触发）
const finalHtml = html.replace(
  /<script src="(?:https:\/\/cdn\.jsdelivr\.net\/npm\/@tencent-ai\/workbuddy-cloud-sdk[^"]*|vendor\/workbuddy-cloud-sdk\.js)"><\/script>/,
  '<script>' + mockJs + '</script>'
);
if (finalHtml === html) { console.error('!! 未能注入 SDK mock：index.html 里的 SDK script 标签格式已变化'); process.exit(1); }

const dom = new JSDOM(finalHtml, { runScripts: 'dangerously', pretendToBeVisual: true });
const { window } = dom;
window.confirm = () => true;   // jsdom 未实现 confirm，测试统一放行
window.alert = () => {};

(async () => {
  let failures = 0;
  const assert = (cond, msg) => { if (!cond) { console.error('  ✗ ' + msg); failures++; } else { console.log('  ✓ ' + msg); } };
  const getCur = () => { try { return window.eval('curUser'); } catch (e) { return null; } };

  if (typeof window.boot !== 'function') { console.error('应用脚本未正确初始化（window.boot 不存在）'); process.exit(1); }

  try { await window.boot(); } catch (e) { console.error('boot 异常:', e); process.exit(1); }

  console.log('\n[1] 登录与会话');
  const cur = getCur();
  assert(cur && cur.id === 'u_test', 'curUser 已设置');
  assert(cur && cur.role === '管理员', '首位登录用户角色为管理员（ensure_profile 逻辑）');
  assert(window.load('orders', []).length === 0, '初始工单缓存为空');

  console.log('\n[2] 新建 / 保存 / 读取（营业工单）');
  const o = window.blankOrder();
  o.contractNo = 'C100'; o.customer = '测试客户'; o.productName = '画册';
  await window.save('orders', [o]);
  let orders = window.load('orders', []);
  assert(orders.length === 1, '保存后缓存含 1 条');
  assert(orders[0].contractNo === 'C100', '合同号正确');
  const savedRow = window.__STORE[o.id];
  assert(savedRow && savedRow.owner_name === '赵宇', '云端 STORE 写入 owner_name');

  console.log('\n[3] 删除');
  await window.delOrder(o.id);
  assert(window.load('orders', []).length === 0, '删除后缓存为空');
  assert(!window.__STORE[o.id], '云端 STORE 同步删除');

  console.log('\n[4] 各模块渲染不报错');
  const renders = ['showList','showPrint','showLayout','showStock','showPurchase','showShipment','showIncoming','showMembers','newOrder','newPrint','newLayout','newStock','newPurchase','newShipment','newIncoming'];
  for (const fn of renders) {
    try { window[fn]('未完成'); assert(true, fn + ' 渲染无异常'); }
    catch (e) { assert(false, fn + ' 渲染异常: ' + e.message); }
  }

  console.log('\n[5] 导入生成（doImport）');
  try {
    window.__imp = { t: 'order', recs: [{ contractNo: 'IMP1', customer: '导入客户' }] };
    await window.doImport();
    const after = window.load('orders', []);
    assert(after.length === 1 && after[0].contractNo === 'IMP1', '导入写入 1 条');
    assert(/^WO/.test(after[0].id), '导入 id 以 WO 前缀生成');
  } catch (e) { assert(false, 'doImport 异常: ' + e.message); }

  console.log('\n[6] 成员管理（profiles 读写）');
  try {
    await window.showMembers();
    const wrap = window.document.getElementById('membersWrap');
    assert(wrap && /赵宇/.test(wrap.innerHTML), '成员列表渲染当前管理员');
    await window.changeRole('u_test', '库房');
    assert(window.__PROFILES['u_test'].role === '库房', 'changeRole 更新云端档案');
    assert(getCur().role === '库房', '改自己角色后 curUser 同步');
  } catch (e) { assert(false, 'showMembers/changeRole 异常: ' + e.message); }

  console.log('\n[7] 批量导入成员（member_invites 写入）');
  try {
    window.eval("curUser.role='管理员'");   // 恢复管理员以通过导入权限校验
    await window.showMembers();             // 以管理员重渲染，确保 invitesWrap 容器存在
    window.openImportMembers();
    const ta = window.document.getElementById('impMemText');
    assert(!!ta, '导入弹窗已渲染文本域');
    ta.value = '张三,13800138000,业务\n李四,13800138001,库房\n王五,139,审核\n赵六,13800138002';
    await window.importMembers();
    assert(window.__INVITES['13800138000'] && window.__INVITES['13800138000'].role === '业务', '有效行写入（业务）');
    assert(window.__INVITES['13800138001'] && window.__INVITES['13800138001'].role === '库房', '有效行写入（库房）');
    assert(!window.__INVITES['139'], '手机号非法行被跳过');
    assert(window.__INVITES['13800138002'] && window.__INVITES['13800138002'].role === '业务', '缺省角色归为业务');
    const iw = window.document.getElementById('invitesWrap');
    assert(iw && /张三/.test(iw.innerHTML), '已导入名单渲染');
  } catch (e) { assert(false, 'importMembers 异常: ' + e.message); }

  console.log('\n[8] 手机号登录自动分配角色（ensure_profile 匹配预注册）');
  try {
    window.__INVITES['13900139000'] = { phone:'13900139000', name:'钱七', role:'审核' };
    window.__setSession({ user:{ id:'u_qian', name:'', phone:'13900139000' } });
    await window.afterLogin({ user:{ id:'u_qian', name:'', phone:'13900139000' } });
    assert(window.__lastEnsure && window.__lastEnsure.p_phone === '13900139000', 'afterLogin 向 ensure_profile 传递手机号');
    const q = getCur();
    assert(q && q.role === '审核', '预注册手机号用户自动获得「审核」角色');
    assert(q && q.name === '钱七', '预注册手机号用户自动获得姓名');
  } catch (e) { assert(false, '手机号匹配异常: ' + e.message); }

  console.log('\n[9] 手机号+密码登录 与 注册设密码');
  try {
    window.switchLoginMode('pwd');
    assert(window.document.getElementById('otpPane').classList.contains('hidden'), '切换后验证码面板隐藏');
    assert(!window.document.getElementById('pwdPane').classList.contains('hidden'), '切换后密码面板显示');
    window.switchLoginMode('otp');
    assert(!window.document.getElementById('otpPane').classList.contains('hidden'), '切回验证码面板显示');

    window.document.getElementById('loginPhone').value='13800138099';
    await window.sendPhoneCode();
    window.document.getElementById('loginOtp').value='123456';
    window.document.getElementById('loginSetPwd').value='abc123';
    await window.submitPhoneLogin();
    assert(window.__PASSWORDS['13800138099']==='abc123', '新用户注册时设置的密码已记录');

    window.document.getElementById('loginPhone').value='13800138099';
    window.document.getElementById('loginPwd').value='abc123';
    await window.submitPasswordLogin();
    const pc=getCur();
    assert(pc && pc.id==='u_pwd', '密码登录成功并进入应用');
    assert(window.__lastPwd && window.__lastPwd.phone==='13800138099', '密码登录向 signInWithPassword 传入手机号');

    window.document.getElementById('loginPhone').value='13800138099';
    window.document.getElementById('loginPwd').value='wrong';
    const before=getCur();
    await window.submitPasswordLogin();
    const after=getCur();
    assert(after.id===before.id, '错误密码不进入应用、session 不变');
  } catch(e){ assert(false,'手机号+密码登录异常: '+e.message); }

  console.log('\n[10] 发货单：业务只能发布、仅库房可确认');
  try {
    window.eval("curUser.role='制单';");
    window.eval("save('shipment',[{id:'SH_test',type:'shipment',shipNo:'SH01',customer:'甲公司',productName:'海报',status:'待发货',owner:curUser.id,owner_name:curUser.name}]);");
    // 业务(制单, 即便本人) 不能确认发货
    window.eval("curUser.role='制单'; window.confirmShip('SH_test');");
    let s1 = window.load('shipment',[]).find(x=>x.id==='SH_test');
    assert(s1 && s1.status==='待发货', '业务(制单)不能确认发货，状态仍为待发货');
    // 库房可以确认发货
    window.eval("curUser.role='库房'; curUser.name='赵宇'; window.confirmShip('SH_test');");
    let s2 = window.load('shipment',[]).find(x=>x.id==='SH_test');
    assert(s2 && s2.status==='已发货', '库房确认后状态变为已发货');
    assert(s2 && s2.shipBy==='赵宇', '库房确认记录操作人');
    // 列表渲染：业务看不到确认按钮，库房能看到
    window.eval("curUser.role='制单'; window.showShipment('待发货');");
    const bizHtml = window.document.getElementById('mainArea').innerHTML;
    window.eval("curUser.role='库房'; window.showShipment('待发货');");
    const whHtml = window.document.getElementById('mainArea').innerHTML;
    assert(!/确认发货/.test(bizHtml), '业务列表不显示「确认发货」按钮');
    assert(/确认发货/.test(whHtml), '库房列表显示「确认发货」按钮');
  } catch(e){ assert(false,'发货确认流程异常: '+e.message); }

  console.log('\n[11] 工艺员角色：可读全部、仅改自己');
  try {
    // 准备一份他人名下的发货单 + 自己名下一份
    window.eval("curUser.role='工艺员';");
    window.eval("save('shipment',[{id:'SH_other',type:'shipment',shipNo:'SH02',customer:'乙公司',productName:'画册',status:'待发货',owner:'u_other',owner_name:'王五'},{id:'SH_mine',type:'shipment',shipNo:'SH03',customer:'丙公司',productName:'说明书',status:'待发货',owner:curUser.id,owner_name:curUser.name}]);");
    assert(window.eval("isProcess()")===true, 'isProcess() 对工艺员返回 true');
    // 工艺员不能确认发货（非库房/管理员）
    window.eval("window.confirmShip('SH_other');");
    let so = window.load('shipment',[]).find(x=>x.id==='SH_other');
    assert(so && so.status==='待发货', '工艺员不能确认发货，状态仍为待发货');
    // 渲染：能读到他人单据（可读全部），但他人的无编辑/删除按钮
    window.eval("window.showShipment('待发货');");
    const html = window.document.getElementById('mainArea').innerHTML;
    assert(/SH02/.test(html), '工艺员列表可见他人（王五）的发货单');
    // 他人单据：不应出现「确认发货」「删除」操作（can=false -> 只读）
    const otherBlock = html.split('SH02')[1].split('SH03')[0];
    assert(!/确认发货/.test(otherBlock), '工艺员对他人单据不显示「确认发货」');
    assert(!/删除/.test(otherBlock), '工艺员对他人单据不显示「删除」');
    // 自己单据：可编辑/删除
    const mineBlock = html.split('SH03')[1];
    assert(/删除/.test(mineBlock), '工艺员对自己单据显示「删除」');
  } catch(e){ assert(false,'工艺员角色异常: '+e.message); }

  console.log('\n[12] 印刷报价单：计价公式、部件表、工单互链');
  try {
    window.eval("curUser.role='管理员'; curUser.name='赵宇';");
    // 书本类计价单：部件表 + 五段公式
    const q1 = window.blankQuote('书本');
    assert(/^BJ\d{6}[A-Z0-9]{3}$/.test(q1.quoteNo), '报价单号格式 BJ+日期+随机后缀：'+q1.quoteNo);
    assert(q1.quoteKind === '书本', '书本模板类型正确');
    q1.customer='江西美术'; q1.productName='精装画册'; q1.qty='300';
    q1.parts=[{name:'封面',paper:'250克白卡',pages:'2',colors:'4+0'},{name:'内文1',paper:'100克太阳',pages:'208',colors:'1+1'}];
    window.syncQuoteRows(q1);
    assert(q1.papers.length===2 && q1.papers[0].name==='封面', '纸张费行按部件自动生成');
    assert(q1.ps.length===2 && q1.prints.length===2, 'PS版/印刷费行按部件自动生成');
    /* 复刻 Excel 例子：封面纸张 1贴×1.4×(100+100)=280；内文 13贴×360×(0.3+0.2)=2340 */
    q1.papers[0]={name:'封面',a1:'1',a2:'1.4',a3:'100',a4:'100'};
    q1.papers[1]={name:'内文1',a1:'13',a2:'360',a3:'0.3',a4:'0.2'};
    assert(window.calcPaper(q1.papers[0])===280, '纸张费公式：封面 1×1.4×(100+100)=280');
    assert(window.calcPaper(q1.papers[1])===2340, '纸张费公式：内文 13×360×(0.3+0.2)=2340');
    /* PS版：封面 1×60×4=240；内文 13×60×2=1560 */
    q1.ps[0]={name:'封面',a1:'1',a2:'60',a3:'4'};
    q1.ps[1]={name:'内文1',a1:'13',a2:'60',a3:'2'};
    assert(window.calcPS(q1.ps[0])===240, 'PS版公式：1×60×4=240');
    assert(window.calcPS(q1.ps[1])===1560, 'PS版公式：13×60×2=1560');
    /* 印刷费：封面 1×16×4×4=256；内文 13×10×2×4=1040 */
    q1.prints[0]={name:'封面',a1:'1',a2:'16',a3:'4',a4:'4'};
    q1.prints[1]={name:'内文1',a1:'13',a2:'10',a3:'2',a4:'4'};
    assert(window.calcPrint(q1.prints[0])===256, '印刷费公式：1×16×4×4=256');
    assert(window.calcPrint(q1.prints[1])===1040, '印刷费公式：13×10×2×4=1040');
    /* 后工序：锁线胶 800 + 亚膜 200 + 塑封 0.3×300=90 + 打包 100 + 送货 200 */
    const setPost=(arr,name,a,b)=>{const r=arr.find(x=>x.name===name);if(r){r.a1=a;r.a2=b;}};
    setPost(q1.postL,'锁线胶','','800'); /* 单价留空用金额?——公式是单价×数量，锁线胶整体800：a1=800,a2=1 */
    setPost(q1.postL,'锁线胶','800','1');
    setPost(q1.postR,'亚膜','200','1');
    setPost(q1.postR,'塑封','0.3','300');
    setPost(q1.postR,'打包','100','1');
    setPost(q1.postR,'送货','200','1');
    q1.freight='';
    const expTotal=280+2340+240+1560+256+1040+800+200+90+100+200;
    assert(Math.abs(window.quoteTotal(q1)-expTotal)<0.01, '合计=各段小计之和 '+window.quoteTotal(q1));
    q1.discount='0';
    assert(Math.abs(window.quoteUnit(q1)-(expTotal/300))<0.01, '单本价=合计÷印数 '+(expTotal/300).toFixed(2));
    await window.save('quote',[q1]);
    const savedQ = window.__STORE[q1.id];
    assert(savedQ && savedQ.type==='quote', '云端 STORE 已写入 quote 类型记录');
    // 包装类：行业行式报价
    const q2 = window.blankQuote('包装');
    assert(q2.quoteKind === '包装', '包装模板类型正确');
    q2.customer='乙食品公司'; q2.productName='礼盒'; q2.qty='1000';
    q2.items=[
      {name:'面纸印刷',spec:'250g白卡 4+0',unit:'个',price:'1.2',qty:'1000'},
      {name:'模切压痕',spec:'',unit:'次',price:'800',qty:'1'},
      {name:'裱糊对裱',spec:'E瓦',unit:'个',price:'0.5',qty:'1000'}
    ];
    assert(window.itemAmount(q2.items[0])===1200, '包装行1：1.2×1000=1200');
    assert(window.itemAmount(q2.items[1])===800, '包装行2：800×1=800');
    assert(window.itemAmount(q2.items[2])===500, '包装行3：0.5×1000=500');
    assert(Math.abs(window.quoteTotal(q2)-2500)<0.01, '包装合计=2500');
    q2.freight='100';
    assert(Math.abs(window.quoteTotal(q2)-2600)<0.01, '包装合计+运费=2600');
    assert(Math.abs(window.quoteUnit(q2)-2.6)<0.01, '包装单只价=2600÷1000=2.6');
    // 包装表单渲染为行式表格（不是书本公式表）
    window.renderQuoteForm(q2);
    let ph = window.document.getElementById('mainArea').innerHTML;
    assert(/包 装 印 刷 报 价 单/.test(ph), '包装表单标题正确');
    assert(/面纸印刷/.test(ph), '包装表单渲染行式明细');
    assert(!/贴数 × 基价 ×（正数 \+ 加放）/.test(ph), '包装表单不再显示书本纸张公式');
    // 手填金额覆盖：amount 优先于 单价×数量
    q2.items[0].amount='1500';
    assert(window.itemAmount(q2.items[0])===1500, '手填金额覆盖公式计算');
    // 书本：设计费输入写入验证（修复 arr[i] 对象误当数组的 bug）
    q1.design={name:'设计费',a1:'20',a2:'208'};
    assert(window.calcDesign(q1.design)===4160, '书本设计费 20×208=4160');
    await window.save('quote', window.load('quote',[]).concat([q2]));
    assert(window.load('quote',[]).length===2, '报价列表含 2 条');
    // 互链：工单关联合同号
    const ord = window.blankOrder();
    ord.contractNo='HT2026'; ord.customer='江西美术'; ord.relatedQuote=q1.quoteNo;
    await window.save('orders',[ord]);
    const ordSaved = window.load('orders',[]).find(x=>x.id===ord.id);
    assert(ordSaved && ordSaved.relatedQuote===q1.quoteNo, '工单已记录关联报价单号');
    // 渲染：报价列表 / 计价表单无异常
    await window.showQuote('全部');
    let mh = window.document.getElementById('mainArea').innerHTML;
    assert(/BJ\d{6}[A-Z0-9]{3}/.test(mh), '报价列表渲染出单号');
    assert(/精装画册/.test(mh), '报价列表渲染出产品');
    window.renderQuoteForm(q1);
    mh = window.document.getElementById('mainArea').innerHTML;
    assert(/纸张费：贴数 × 基价 ×（正数 \+ 加放）|纸张费/.test(mh), '计价表单渲染纸张费分区');
    assert(/印刷费：贴数 × 基价 × 色数 × 令数|印刷费/.test(mh), '计价表单渲染印刷费分区');
    assert(/锁线胶/.test(mh), '后工序渲染装订项');
    assert(/模切板/.test(mh), '后工序渲染模切项');
    assert(/单本价/.test(mh), '合计区渲染单本价');
    // 工单编辑表单含报价下拉
    window.editOrder(ord.id);
    mh = window.document.getElementById('mainArea').innerHTML;
    assert(!!window.document.getElementById('f_relatedQuote'), '工单表单含关联报价下拉框');
    assert(mh.includes(q1.quoteNo), '工单表单下拉含该报价单号');
    // 关联去重：新建另一张工单时，已被占用的报价单不再出现在下拉
    const ord2 = window.blankOrder();
    ord2.contractNo='HT2027';
    window.renderForm(ord2);
    const sel = window.document.getElementById('f_relatedQuote');
    const optVals=[...sel.options].map(op=>op.value);
    assert(!optVals.includes(q1.quoteNo), '新工单下拉不再出现已关联的报价单号');
    // 反向：已被报价单占用的合同号不再出现在新报价单下拉
    q1.relatedOrder='HT2026';
    await window.save('quote', window.load('quote',[]));
    const q3 = window.blankQuote('书本');
    window.renderQuoteForm(q3);
    const sel2 = window.document.getElementById('f_relatedOrder');
    const optVals2=[...sel2.options].map(op=>op.value);
    assert(!optVals2.includes('HT2026'), '新报价单下拉不再出现已关联的合同号');
    // 自己编辑时保留已关联项
    window.editOrder(ord.id);
    const sel3 = window.document.getElementById('f_relatedQuote');
    const optVals3=[...sel3.options].map(op=>op.value);
    assert(optVals3.includes(q1.quoteNo), '编辑原工单时自己关联的报价单仍在下拉');
    // 工单列表显示 💰报价 链接
    window.showList();
    mh = window.document.getElementById('mainArea').innerHTML;
    assert(/💰报价/.test(mh), '工单列表显示报价跳转链接');
    // 权限：库房不能编辑他人报价
    window.eval("curUser.role='库房';");
    assert(window.canEditQuote(q1)===false, '库房对他人报价无编辑权');
    window.eval("curUser.role='管理员';");
    assert(window.canEditQuote(q1)===true, '管理员可编辑任意报价');
  } catch(e){ assert(false,'报价单模块异常: '+e.message); }

  console.log('\n[13] 审核流：工单需审核员通过才下发，工艺员只见已下发，后续单据强制挂接');
  try {
    window.eval("curUser.id='u_biz'; curUser.role='制单'; curUser.name='小业务';");
    // 业务员新建工单 → 默认待审核
    const wo = window.blankOrder();
    assert(wo.status === '待审核', '新工单默认待审核');
    wo.contractNo='SH2026'; wo.customer='丁公司'; wo.productName='手提袋';
    await window.save('orders', window.load('orders',[]).concat([wo]));
    // 工艺员此时看不到该工单
    window.eval("curUser.role='工艺员';");
    window.showList();
    let mh = window.document.getElementById('mainArea').innerHTML;
    assert(!/SH2026/.test(mh), '工艺员看不到待审核工单');
    // 业务员也不能自审
    window.eval("curUser.role='制单';");
    await window.auditOrder(wo.id, true);
    let w1 = window.load('orders',[]).find(x=>x.id===wo.id);
    assert(w1.status==='待审核', '业务员(制单)不能审核，状态仍待审核');
    // 审核员通过 → 已下发
    window.eval("curUser.role='审核'; curUser.name='审核老王';");
    await window.auditOrder(wo.id, true);
    let w2 = window.load('orders',[]).find(x=>x.id===wo.id);
    assert(w2.status==='已下发', '审核员通过后工单已下发');
    assert(w2.auditBy==='审核老王', '记录审核人');
    // 工艺员现在可见
    window.eval("curUser.role='工艺员';");
    window.showList();
    mh = window.document.getElementById('mainArea').innerHTML;
    assert(/SH2026/.test(mh), '工艺员能看到已下发工单');
    // 2026-11-03 需求变更：移除"必须挂接已下发工单"限制——印刷/拼版可独立新建保存
    await window.save('orders', window.load('orders',[]).filter(x=>x.id!==wo.id));
    assert(window.releasedOrders().length===0, '已无已下发工单');
    window.newPrint();
    mh = window.document.getElementById('mainArea').innerHTML;
    assert(/印刷用料/.test(mh), '无已下发工单时也可直接新建印刷工单（不再弹选择器）');
    await window.savePrint();
    assert(window.load('print',[]).length===1, '独立印刷工单直接保存成功（无需挂接）');
    // 拼版单同样自由新建
    window.renderLayoutForm(window.blankLayout());
    await window.saveLayout();
    assert(window.load('layout',[]).length>=1, '独立拼版单直接保存成功（无需挂接）');
    // 报价单审核流
    window.eval("curUser.role='制单';");
    const qq = window.blankQuote('包装');
    qq.quoteNo='BJ261029099'; qq.status='待审核';
    await window.save('quote', window.load('quote',[]).concat([qq]));
    await window.auditQuote(qq.id, false);
    let qa = window.load('quote',[]).find(x=>x.id===qq.id);
    assert(qa.status==='待审核', '制单不能审报价（仍待审核）');
    window.eval("curUser.role='审核';");
    window.prompt=()=> '价格过低';
    await window.auditQuote(qq.id, false);
    qa = window.load('quote',[]).find(x=>x.id===qq.id);
    assert(qa.status==='已驳回' && qa.auditNote==='价格过低', '审核员驳回报价并记录原因');
    window.eval("curUser.role='制单';");
    await window.resubmitQuote(qq.id);
    qa = window.load('quote',[]).find(x=>x.id===qq.id);
    assert(qa.status==='待审核', '业务员重新提交后回到待审核');
    window.eval("curUser.role='审核';");
    await window.auditQuote(qq.id, true);
    qa = window.load('quote',[]).find(x=>x.id===qq.id);
    assert(qa.status==='已审核', '审核员通过后报价已审核');
  } catch(e){ assert(false,'审核流异常: '+e.message); }

  console.log('\n[14] 单号查重：合同号/报价单号/各单据号全局唯一');
  try {
    window.eval("curUser.role='管理员'; curUser.name='赵宇'; curUser.id='u_zhao';");
    // 甲业务员建了 HT-A
    const oA = window.blankOrder(); oA.contractNo='HT-A'; oA.customer='甲客户';
    await window.save('orders',[oA]);
    // 乙业务员（看不到甲的单）想存同号 → 云端查重拦截
    let taken = await window.checkNoTaken('orders','contractNo','HT-A',undefined);
    assert(taken && taken.owner_name==='赵宇', '云端查重能跨业务员发现合同号 HT-A 已被占用');
    // 模拟 saveOrder 的拦截路径：renderForm 后填同号保存
    const oB = window.blankOrder(); oB.contractNo='HT-A';
    window.renderForm(oB);
    window.document.getElementById('f_contractNo').value='HT-A';
    window._cur=oB; oB.contractNo='HT-A';
    await window.saveOrder();
    const after = window.load('orders',[]);
    assert(after.filter(x=>x.contractNo==='HT-A').length===1, '重复合同号保存被拦截（仍只有1条HT-A）');
    // 自己编辑不改号 → 不拦
    const ok2 = await window.checkNoTaken('orders','contractNo','HT-A',oA.id);
    assert(ok2===null, '编辑自己单据（排除自身id）不误拦');
    // 报价单号：随机生成 + 保存前查重换号
    const qn1=window.genQuoteNo(), qn2=window.genQuoteNo();
    assert(qn1!==qn2, '报价单号随机生成不顺序撞号（'+qn1+' ≠ '+qn2+'）');
    assert(/^BJ\d{6}[A-Z0-9]{3}$/.test(qn1), '报价单号格式 BJ+日期+随机后缀');
  } catch(e){ assert(false,'单号查重异常: '+e.message); }

  console.log('\n[15] 自动同步：他人变动无需重登/刷新即可见');
  try {
    window.eval("curUser.role='管理员'; curUser.name='赵宇'; curUser.id='u_zhao';");
    // 模拟当前在工单列表
    window.showList();
    // “另一位同事”在云端直接写了一条新工单（绕过本页面缓存）
    const otherOrder = window.blankOrder();
    otherOrder.contractNo='SYNC-HT-1'; otherOrder.customer='同步测试客户';
    const row={id:otherOrder.id,type:'orders',owner_name:'张浩',status:'待审核',data:otherOrder};
    window.__STORE[otherOrder.id]=row;   // 直接写云端 STORE，模拟他人保存
    // 触发同步
    await window.syncNow(true);
    let cached = window.load('orders',[]).find(x=>x.id===otherOrder.id);
    assert(!!cached, '同步后缓存里出现他人的新工单');
    assert(cached && cached.customer==='同步测试客户', '同步取回内容正确');
    // 列表自动刷新（当前在列表页，应自动显示）
    const mh = window.document.getElementById('mainArea').innerHTML;
    assert(/同步测试客户/.test(mh), '列表自动渲染出他人新工单（无需刷新页面）');
    // 表单编辑中：同步只更新缓存，不打断表单
    window.renderForm(window.blankOrder());
    const otherOrder2 = window.blankOrder();
    otherOrder2.contractNo='SYNC-HT-2';
    window.__STORE[otherOrder2.id]={id:otherOrder2.id,type:'orders',owner_name:'张浩',status:'待审核',data:otherOrder2};
    await window.syncNow(true);
    assert(!!window.load('orders',[]).find(x=>x.id===otherOrder2.id), '编辑表单时缓存仍同步更新');
    assert(!!window.document.querySelector('.form-card'), '编辑中的表单未被自动刷新打断');
    // 手动同步提示
    await window.syncNow(false);   // 无变化时应提示“已是最新”
    // 定时器管理
    window.startAutoSync();
    assert(window.eval('_syncTimer')!==null, '登录后自动同步定时器已启动');
    window.stopAutoSync();
    assert(window.eval('_syncTimer')===null, '退出登录时定时器停止');
    window.startAutoSync();   // 恢复
  } catch(e){ assert(false,'自动同步异常: '+e.message); }

  console.log('\n[16] 单号登记簿：年月+3位连号，全员可见');
  try {
    window.eval("curUser.role='管理员'; curUser.name='赵宇'; curUser.id='u_zhao';");
    // 首个号：当月 001
    const r1 = await window.nextRegNo();
    const ym = String(new Date().getFullYear())+String(new Date().getMonth()+1).padStart(2,'0');
    assert(r1.no===ym+'001', '第一个登记号 = '+ym+'001（实际 '+r1.no+'）');
    // 登记两个号
    const rec1=window.blankRegNo(r1.no,r1.seq); rec1.remark='画册报价';
    await window.save('regno',[rec1]);
    const r2 = await window.nextRegNo();
    assert(r2.no===ym+'002', '第二个登记号连号 002');
    const rec2=window.blankRegNo(r2.no,r2.seq);
    await window.save('regno', window.load('regno',[]).concat([rec2]));
    // 有缺口时跳号：插入一个 003（模拟他人领先）后再领应为 004
    const rec3=window.blankRegNo(ym+'003',3);
    await window.save('regno', window.load('regno',[]).concat([rec3]));
    const r4 = await window.nextRegNo();
    assert(r4.no===ym+'004', '有缺口时跳到 004（不冲突）');
    // 列表渲染（全员可见）
    window.showRegNo();
    const rh = window.document.getElementById('mainArea').innerHTML;
    assert(rh.includes(ym+'001') && rh.includes(ym+'002'), '登记列表渲染出单号');
    assert(/画册报价/.test(rh), '登记列表渲染用途备注');
    // 他人也能看到（库房角色渲染不报错且可见）
    window.eval("curUser.role='库房';");
    window.showRegNo();
    assert(/已登记/.test(window.document.getElementById('mainArea').innerHTML), '其他角色也能查看登记簿');
    // 标记使用
    window.eval("curUser.role='管理员';");
    window.prompt=()=> 'HT-REG-1';
    await window.markRegUsed(rec1.id);
    const used=window.load('regno',[]).find(x=>x.id===rec1.id);
    assert(used.status==='已使用' && used.usedContractNo==='HT-REG-1', '标记已使用并记录关联合同');
    // 删除释放：删掉 002 后再领可复用
    await window.delRegNo(rec2.id);
    const rAgain = await window.nextRegNo();
    assert(rAgain.no===ym+'002' || rAgain.no===ym+'004', '删除后号可被重新领取');
  } catch(e){ assert(false,'单号登记簿异常: '+e.message); }

  console.log('\n[17] 书本计价：制版/纸张/PS/印刷可增删行，手动行不被部件同步冲掉');
  try {
    window.eval("curUser.role='管理员'; curUser.name='赵宇';");
    const q = window.blankQuote('书本');
    assert(Array.isArray(q.plates) && q.plates.length===1, '制版费为多行数组（默认1行）');
    // 制版两行
    q.plates=[{name:'封面制版',a1:'60',a2:'4'},{name:'内文制版',a1:'60',a2:'26'}];
    assert(window.calcPlate(q.plates[0])===240 && window.calcPlate(q.plates[1])===1560, '制版多行各自计价');
    assert(Math.abs(window.quoteTotal(q)-1800)<0.01, '多行制版合计计入 1800');
    // 旧数据兼容：plate 单对象仍能算
    const legacy={parts:[{name:'x'}],design:{},plate:{name:'制版费',a1:'10',a2:'10'},papers:[],ps:[],prints:[],postL:[],postR:[],freight:''};
    assert(window.calcPlate(legacy.plate)===100, '旧版单行 plate 数据兼容');
    assert(window.quoteTotal(legacy)===100, '旧数据合计兼容（100）');
    // 手动行不被部件同步冲掉
    q.parts=[{name:'封面',paper:'',pages:'',colors:''}];
    q.papers=[{name:'封面',a1:'1',a2:'1',a3:'1',a4:'1'},{name:'特殊纸(手动)',a1:'2',a2:'2',a3:'1',a4:'1'}];
    window.syncQuoteRows(q);
    assert(q.papers.length===2, '部件同步后保留手动行（仍2行）');
    assert(!!q.papers.find(r=>r.name==='特殊纸(手动)'), '手动行内容保留');
    // 渲染含增行按钮
    window.renderQuoteForm(q);
    const qh = window.document.getElementById('mainArea').innerHTML;
    assert(/新增制版行/.test(qh), '渲染制版增行按钮');
    assert(/新增纸张行/.test(qh), '渲染纸张增行按钮');
    assert(/新增PS版行/.test(qh), '渲染PS版增行按钮');
    assert(/新增印刷行/.test(qh), '渲染印刷增行按钮');
    assert(/特殊纸\(手动\)/.test(qh), '表单显示手动行');
    // addQCalcRow / rmQCalcRow
    const before=q.ps.length;
    window._quote=q; window.addQCalcRow('ps');
    assert(q.ps.length===before+1, 'addQCalcRow 增行成功');
    window.rmQCalcRow('ps',q.ps.length-1);
    assert(q.ps.length===before, 'rmQCalcRow 删行成功');
    // updQCalc 对 plates 数组写入
    window.renderQuoteForm(q);
    window.updQCalc('plate',0,'a1','60');
    assert(q.plates[0].a1==='60', 'updQCalc 写入 plates 数组');
  } catch(e){ assert(false,'计价增行异常: '+e.message); }

  console.log('\n[18] 财务角色与对账总览');
  try {
    // 角色显示
    assert(window.roleLabel2('财务')==='财务', '财务角色标签正确');
    // 财务权限：看不到对账入口的角色判断
    window.eval("curUser.role='财务';");
    assert(window.eval('isFinance()')===true, 'isFinance() 对财务返回 true');
    assert(window.canReconcile()===true, '财务可对账');
    window.eval("curUser.role='制单';");
    assert(window.canReconcile()===false, '制单不能对账');
    // 准备数据：1张已成交报价（100元）+1张采购单（60元）
    window.eval("curUser.role='财务'; curUser.name='钱会计'; curUser.id='u_fin';");
    const rq=window.blankQuote('包装');
    rq.quoteNo='BJ-FIN-1'; rq.status='已成交'; rq.customer='甲客户';
    rq.items=[{name:'印刷',spec:'',unit:'个',price:'100',qty:'1',amount:''}];
    await window.save('quote', window.load('quote',[]).concat([rq]));
    const rp=window.blankPurchase();
    rp.poNo='PO-FIN-1'; rp.supplier='乙供应商';
    rp.items=[{name:'纸',spec:'',qty:'2',unit:'令',price:'30'}];
    await window.save('purchase', window.load('purchase',[]).concat([rp]));
    // 渲染对账页
    window.showReconcile();
    let fh=window.document.getElementById('mainArea').innerHTML;
    assert(/应收总额/.test(fh), '对账页渲染应收汇总');
    assert(/BJ-FIN-1/.test(fh), '应收列表含已成交报价');
    assert(/PO-FIN-1/.test(fh), '应付列表含采购单');
    assert(/¥100\.00/.test(fh), '应收金额 100 正确');
    assert(/¥60\.00/.test(fh), '应付金额 60 正确');
    assert(/¥40\.00/.test(fh), '净额 40 正确（100-60）');
    // 标记结清
    await window.toggleSettle('quote',rq.id);
    const rq2=window.load('quote',[]).find(x=>x.id===rq.id);
    assert(rq2.settled==='已结清', '报价单标记已结清');
    window.showReconcile();
    fh=window.document.getElementById('mainArea').innerHTML;
    assert(/已结清/.test(fh), '汇总区反映结清状态');
    // 采购付款
    await window.toggleSettle('purchase',rp.id);
    const rp2=window.load('purchase',[]).find(x=>x.id===rp.id);
    assert(rp2.payStatus==='已付款', '采购单标记已付款');
    // 制单角色打开对账被拒（先切回列表清掉旧画面，再验证不渲染）
    window.eval("curUser.role='制单';");
    window.showList();
    window.showReconcile();
    assert(!/应收总额/.test(window.document.getElementById('mainArea').innerHTML), '非财务角色不渲染对账页');
  } catch(e){ assert(false,'财务对账异常: '+e.message); }

  console.log('\n[19] 同合同号数量一致性校验（营业/印刷/拼版）');
  try {
    window.eval("curUser.role='管理员'; curUser.name='赵宇'; curUser.id='u_zhao';");
    // 准备：营业工单 500 本
    const qo=window.blankOrder();
    qo.contractNo='QTYS-1'; qo.customer='数量测试'; qo.quantity='500';
    await window.save('orders',[qo]);
    // 印刷工单数量 300 → confirm 弹窗；confirm=true（坚持保存）
    const qp=window.blankPrint();
    qp.contractNo='QTYS-1'; qp.quantity='300';
    window.renderPrintForm(qp);
    window.confirm=()=>true;
    await window.savePrint();
    assert(window.load('print',[]).some(x=>x.contractNo==='QTYS-1'&&x.quantity==='300'), '确认坚持后印刷工单保存成功');
    // confirm=false（回去修改）→ 不保存
    const qp2=window.blankPrint();
    qp2.contractNo='QTYS-1'; qp2.quantity='999';
    window.renderPrintForm(qp2);
    window.confirm=()=>false;
    await window.savePrint();
    assert(!window.load('print',[]).some(x=>x.quantity==='999'), '取消后不保存（回去修改）');
    // 数量一致 → 不弹窗直接保存（编辑已存在的那张印刷工单为500）
    let confirmCalled=false;
    window.confirm=()=>{confirmCalled=true;return true;};
    const qpSaved=window.load('print',[]).find(x=>x.contractNo==='QTYS-1'&&x.quantity==='300');
    qpSaved.quantity='500';
    window.renderPrintForm(qpSaved);
    await window.savePrint();
    assert(window.load('print',[]).some(x=>x.id===qpSaved.id&&x.quantity==='500'), '数量一致时正常保存（无差异不弹窗）');
    assert(!confirmCalled, '一致时未弹出确认框');
    // 差异检测函数
    const diffs=window.qtyMismatch('QTYS-1','300','print',null);
    assert(diffs.some(x=>x.label==='营业工单'&&x.qty==='500'), 'qtyMismatch 检出营业工单500差异');
    const none=window.qtyMismatch('QTYS-1','500','print',null);
    assert(none.length===0, '数量一致时无差异');
    // 拼版单校验（qty 字段）
    const ql=window.blankLayout();
    ql.contractNo='QTYS-1'; ql.qty='300';
    window.renderLayoutForm(ql);
    window.confirm=()=>false;   // 不一致 → 取消
    await window.saveLayout();
    assert(!window.load('layout',[]).some(x=>x.qty==='300'&&x.contractNo==='QTYS-1'), '拼版单数量不一致被取消时不保存');
    window.confirm=()=>true;    // 坚持保存
    await window.saveLayout();
    assert(window.load('layout',[]).some(x=>x.qty==='300'&&x.contractNo==='QTYS-1'), '拼版单确认坚持后保存');
    // 列表角标（拼版300 vs 营业500 不一致 → 三处列表均应有角标）
    window.showList();
    assert(/⚠数量/.test(window.document.getElementById('mainArea').innerHTML), '营业工单列表显示⚠数量角标');
    window.showPrint();
    assert(/⚠数量/.test(window.document.getElementById('mainArea').innerHTML), '印刷工单列表显示⚠数量角标');
    window.showLayout('未完成');
    assert(/⚠数量/.test(window.document.getElementById('mainArea').innerHTML), '拼版单列表显示⚠数量角标');
    // 编辑自身不参与比对（excludeId）
    const selfDiff=window.qtyMismatch('QTYS-1','500','print',qpSaved.id);
    assert(!selfDiff.some(x=>x.id===qpSaved.id), '排除自身单据');
    window.confirm=()=>true;
  } catch(e){ assert(false,'数量校验异常: '+e.message); }

  console.log('\n==== 结果: ' + (failures === 0 ? '全部通过 ✅' : (failures + ' 项失败 ❌')) + ' ====');
  process.exit(failures === 0 ? 0 : 1);
})();
