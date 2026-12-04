import { id, now } from './util.mjs';

export function seedDemo(store) {
  const existing = store.owner();
  if (existing) {
    if (!existing.is_demo) throw new Error('拒绝把真实个人数据库作为演示数据库启动');
    return;
  }
  store.transaction(() => {
    const userId = id();
    store.db.prepare('INSERT INTO users(id,name,password_hash,is_demo,created_at) VALUES(?,?,?,?,?)').run(userId, '演示学习者', null, 1, now());
    const os = store.createCourse(userId, { name: '操作系统', color: '#3977d5' }, true);
    const network = store.createCourse(userId, { name: '计算机网络', color: '#179a8b' }, true);
    const iot = store.createCourse(userId, { name: '物联网', color: '#9b6dc7' }, true);
    const definitions = [
      ['进程调度', '从就绪进程中选择接下来获得CPU的进程。练习时先明确是否允许抢占。', os.id, ['CPU调度']],
      ['等待时间', '进程在就绪队列中等待CPU的时间。无I/O的单次CPU任务可用周转时间减去运行时间计算。', os.id, ['Waiting time']],
      ['互斥与同步', '互斥约束共享资源的并发访问，同步协调执行之间的先后关系。', os.id, ['并发控制']],
      ['TCP连接', 'TCP通过连接状态、序号和确认机制支持可靠的字节流传输。', network.id, ['Transmission Control Protocol']],
      ['流量控制', '发送方根据接收方可用缓冲区调整发送量，避免接收方来不及处理。', network.id, ['接收窗口']],
      ['DNS', '把域名映射到记录的分布式命名系统，查询可能经过多级服务器与缓存。', network.id, ['域名系统']],
      ['MQTT', '围绕主题组织消息的发布与订阅协议，常用于资源受限设备和物联网场景。', iot.id, ['消息队列遥测传输']],
      ['发布与订阅', '发布者向主题发送消息，订阅者通过代理接收感兴趣主题的消息。', iot.id, ['Pub/Sub']],
      ['传感器采样', '按时间间隔获取传感器读数，需结合信号变化和设备资源选择采样策略。', iot.id, ['采样周期']],
    ];
    const concepts = definitions.map(([name, description, course, aliases]) => store.createConcept(userId, { name, description, course, aliases }, true));
    const schedule = store.createNote(userId, {
      title: '非抢占SJF：先画时间线，再算等待时间', course: os.id, status: 'review', type: 'exercise', conceptIds: [concepts[0].id, concepts[1].id], favorite: true,
      content: '> 示例资料：用于体验功能，不代表你的学习记录。\n\n## 题目条件\n\n单核、无I/O，忽略切换开销。A/B/C/D到达时间为0、2、4、5，运行时间为7、4、1、4。采用非抢占SJF；时长相同按较早到达优先。\n\n## 一条可核对的时间线\n\nA：0—7；C：7—8；B：8—12；D：12—16。\n\nC在时刻4到达时，A继续运行。C等待时间为7−4=3，周转时间为8−4=4。\n\n平均周转时间为8，平均等待时间为4。\n\n## 易混淆点\n\n“短任务优先”不等于“新短任务到达后立即抢占”。先看题目是否允许抢占。',
      questions: [{ text: '如果改为抢占式最短剩余时间，执行顺序会如何变化？', resolved: false }],
    }, true);
    store.createNote(userId, { title: '互斥与同步：两种不同的约束', course: os.id, status: 'draft', conceptIds: [concepts[2].id], content: '> 示例资料：可以编辑或删除。\n\n互斥关注“同一时刻谁能访问共享资源”，同步关注“某一步必须等另一件事完成”。\n\n练习：把生产者与消费者问题中的共享缓冲区、空位数量和已填充数量分别标出来。', questions: [{ text: '互斥锁能单独解决生产者与消费者的全部等待关系吗？', resolved: false }] }, true);
    const tcp = store.createNote(userId, { title: 'TCP流量控制：从接收窗口理解', course: network.id, status: 'ready', conceptIds: [concepts[3].id, concepts[4].id], content: '> 示例资料：这是一份虚构的学习笔记。\n\n## 先分清两个问题\n\n流量控制关注接收方能否来得及处理数据；拥塞控制关注网络是否承受得住发送量。\n\n接收方公布接收窗口，发送方据此限制尚未确认的数据量。实际发送还会受到拥塞窗口等因素影响。\n\n## 自检\n\n解释为什么“接收方很快”不代表“网络一定不拥塞”。', favorite: true }, true);
    store.createNote(userId, { title: '一次DNS查询可能经过哪些地方？', course: network.id, status: 'draft', conceptIds: [concepts[5].id], content: '> 示例资料：用于展示概念与笔记的连接。\n\n先检查本地与递归解析器的缓存。缓存未命中时，递归解析器可继续查询根、顶级域和权威服务器，取得所需记录。\n\n记录的TTL影响缓存的保留时间。', questions: [{ text: '递归查询与迭代查询的职责有什么区别？', resolved: false }] }, true);
    const mqtt = store.createNote(userId, { title: 'MQTT：设备、主题与消息代理', course: iot.id, status: 'ready', conceptIds: [concepts[6].id, concepts[7].id], content: '> 示例资料：设备名称和场景均为虚构。\n\n假设温度节点向 demo/room/temperature 发布读数，仪表盘订阅该主题。消息代理负责在两者之间分发消息。\n\n发布者无需逐一知道订阅者，订阅者也不必与每个设备建立直接连接。\n\n设计时还需明确认证、授权、消息保留和服务质量要求。' }, true);
    store.createNote(userId, { title: '采样周期：变化速度与设备资源', course: iot.id, status: 'review', conceptIds: [concepts[8].id, concepts[6].id], content: '> 示例资料：未连接任何真实设备。\n\n采样更频繁会产生更多数据，也可能增加通信、计算和能耗。应根据待观察现象的变化速度和具体误差要求选择周期。\n\n先定义想回答的问题，再确定采样与上传策略。', questions: [{ text: '本地采样频率与网络上传频率必须相同吗？', resolved: false }] }, true);
    store.createRelation(userId, { from: concepts[0].id, to: concepts[1].id, type: 'explains', status: 'confirmed', evidence: '示例调度题用执行时间线计算等待时间。', sourceNoteId: schedule.id }, true);
    store.createRelation(userId, { from: concepts[3].id, to: concepts[4].id, type: 'related', status: 'confirmed', evidence: '流量控制是理解TCP传输行为的一个角度。', sourceNoteId: tcp.id }, true);
    store.createRelation(userId, { from: concepts[7].id, to: concepts[6].id, type: 'prerequisite', status: 'confirmed', evidence: '先理解发布与订阅，再阅读MQTT中的主题与代理。', sourceNoteId: mqtt.id }, true);
    store.createRelation(userId, { from: concepts[8].id, to: concepts[6].id, type: 'related', status: 'suggested', evidence: '示例建议：讨论采样策略如何影响消息上传频率。' }, true);
    store.createPath(userId, { title: '从调度策略到等待时间', conceptIds: [concepts[0].id, concepts[1].id, concepts[2].id] }, true);
    store.createPath(userId, { title: '理解一条物联网消息', conceptIds: [concepts[8].id, concepts[7].id, concepts[6].id] }, true);
  });
}
