import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { WebLineupEditor } from '../plaza/WebLineupEditor';
import { LineupWorkshopView } from './LineupWorkshopView';
import { addUnitToStage, createDefaultWorkshopLineup, updateWorkshopRound } from './lineupWorkshopModel';
import { resolveLineupImageUrl, storeLineupImage } from './lineupImageStore';
import {
  deleteSavedWorkshopLineup, loadSavedWorkshopLineups, loadWorkshopDraft, SAVED_WORKSHOP_LINEUPS_KEY,
  saveWorkshopDraft, upsertSavedWorkshopLineup,
} from './lineupWorkshopStorage';

const wait = (ms = 25) => new Promise(resolve => setTimeout(resolve, ms));
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
async function until(ready: () => boolean, message: string) {
  for (let n = 0; n < 200; n++) {
    if (ready()) return;
    await wait();
  }
  throw new Error(message);
}
const draft = () => loadWorkshopDraft()!.lineup;
const saved = () => loadSavedWorkshopLineups();
const button = (text: string) => Array.from(document.querySelectorAll('button'))
  .find(el => el.textContent!.trim().startsWith(text));
async function click(text: string) {
  const el = button(text);
  check(el && !el.disabled, `操作不可用：${text}`);
  el.click();
  await wait();
}
async function close() {
  const el = document.querySelector<HTMLButtonElement>('dialog[open] header button');
  check(el, '未打开对话框');
  el.click();
  await wait();
}
const title = () => document.querySelector<HTMLInputElement>('.w-title-input, .we-title-input')!;
function type(input: HTMLInputElement, text: string) {
  input.focus();
  input.select();
  check(document.execCommand('insertText', false, text), '无法输入文本');
}
function App({ web }: { web: boolean }) {
  const [items, setItems] = useState(saved);
  const props = { savedLineups: items, onSavedLineupsChange: setItems, plazaSession: null };
  const unexpected = () => { throw new Error('不应调用线上操作'); };
  return web
    ? <WebLineupEditor {...props} onGoToComp={unexpected} onOpenImage={unexpected} onRequireAuth={unexpected}
        onPlazaCompPublished={unexpected} onPlazaCompDeleted={unexpected} />
    : <LineupWorkshopView {...props} onRequireAuth={unexpected} />;
}
async function mount(web: boolean) {
  createRoot(document.body).render(<App web={web} />);
  await until(() => Boolean(title()), '编辑器未挂载');
}
function image(color: string) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return canvas;
}
async function upload(web: boolean, color: string) {
  if (!web) {
    await click('导出一图流');
    await until(() => Boolean(button('不满意') && !button('不满意')!.disabled), '生成未结束');
  }
  const file = document.querySelector<HTMLInputElement>('input[type=file][accept^="image/"]')!;
  const blob = await new Promise<Blob>(resolve => image(color).toBlob(value => resolve(value!)));
  const data = new DataTransfer();
  data.items.add(new File([blob], 'ref.png', { type: 'image/png' }));
  file.files = data.files;
  file.dispatchEvent(new Event('change', { bubbles: true }));
  await wait();
  if (!web) await close();
}

export async function edit(web: boolean) {
  const library = web ? '本地库' : '载入本地';
  const save = web ? '保存本地' : '校验并保存';
  const base = createDefaultWorkshopLineup();
  const originalRef = await storeLineupImage(image('red').toDataURL());
  base.title = '原稿';
  base.cloudCompId = 'published';
  base.author = { nickname: '作者' };
  base.summary.referenceImageSource = 'custom';
  base.summary.referenceImageUrl = originalRef;
  check(saveWorkshopDraft(base), '初始草稿');
  let original = updateWorkshopRound(base, 15, { instruction: '原稿末轮' });
  for (const op of ['砾', '折桠', '灰喉']) original = addUnitToStage(original, 'stage-3', op).lineup;
  check(upsertSavedWorkshopLineup(original), '初始库');
  const snapshot = localStorage.getItem(SAVED_WORKSHOP_LINEUPS_KEY);
  await mount(web);
  type(title(), '未保存内容');
  await click('另存为');
  await click('保存副本');
  check(document.querySelector('dialog[open]')?.textContent?.includes('3 名干员'), '无效阵容应拦截');
  await close();
  check(title().value === '未保存内容' && button('更新线上'), '校验失败切换了编辑器');
  await click(library);
  await click('序列 0');
  check(!button('复制并编辑'), '空序列出现复制操作');
  await click('序列 I');
  window.confirm = () => false;
  await click('复制并编辑');
  if (web) await close();
  else await click('取消并保留');
  check(title().value === '未保存内容' && button('更新线上'), '取消离开丢失原稿');
  check(localStorage.getItem(SAVED_WORKSHOP_LINEUPS_KEY) === snapshot, '失败或取消写了库');
  window.confirm = () => true;
  await click(library);
  if (web) {
    document.querySelector<HTMLButtonElement>('.we-list-row-main')!.click();
    await wait();
  } else {
    await click('载入编辑');
    await click('放弃改动');
  }
  check(title().value === '原稿', '没有载入原稿');
  if (web) {
    await click('展开补充');
    await click('展开逐回合');
  }
  const round = document.querySelector<HTMLInputElement>('input[aria-label^="R15 "], input[placeholder^="R15 "]')!;
  type(round, '未保存末轮');
  await upload(web, 'green');
  await until(() => !button('另存为')!.disabled, '换图未完成');
  await click('另存为');
  await click('取消');
  check(round.value === '未保存末轮' && button('更新线上'), '取消命名丢失原稿');
  window.dispatchEvent(new Event('pagehide'));
  const draftKey = 'stronghold.workshop.draft.v1';
  const before = localStorage.getItem(draftKey);
  const set = Storage.prototype.setItem;
  for (const blocked of [draftKey, SAVED_WORKSHOP_LINEUPS_KEY]) {
    Storage.prototype.setItem = function (key, value) {
      if (key === blocked) throw new DOMException('full', 'QuotaExceededError');
      set.call(this, key, value);
    };
    await click('另存为');
    await click('保存副本');
    check(document.body.textContent?.includes('保存失败'), '未报告配额错误');
    if (!web || blocked === draftKey) {
      await click(library);
      await click('复制并编辑');
      if (!web) await click(blocked === draftKey ? '放弃改动' : '先保存到本地');
      check(document.body.textContent?.includes(blocked === draftKey ? '复制失败' : '保存失败'), '离开时写入失败未提示');
    }
    Storage.prototype.setItem = set;
    check(localStorage.getItem(SAVED_WORKSHOP_LINEUPS_KEY) === snapshot, '换图或配额失败改写原库');
    check(localStorage.getItem(draftKey) === before, '配额失败改变了旧草稿');
    check(draft().id === original.id && draft().cloudCompId === 'published' && button('更新线上')
      && round.isConnected && round.value === '未保存末轮', '失败切换身份或丢失输入');
  }
  const newRef = draft().summary.referenceImageUrl;
  check(newRef.startsWith('idb://') && newRef !== originalRef, '未换图');
  await click('另存为');
  type(document.querySelector<HTMLInputElement>('dialog[open] input')!, '新稿');
  await click('保存副本');
  if (!web) await close();
  const copy = saved()[0];
  check(copy.title === '新稿' && copy.id !== original.id && !copy.cloudCompId && button('发布到广场'), '另存身份不独立');
  check(copy.summary.referenceImageUrl === newRef && copy.rounds[14].instruction === '未保存末轮', '另存没有取快照');
  check(!round.isConnected, '未隔离原输入历史');
  title().focus();
  document.execCommand('undo');
  check(title().value === '新稿', '撤销越过副本边界');
  type(title(), '二次保存');
  document.execCommand('undo');
  check(title().value === '新稿', '副本内撤销失败');
  document.execCommand('redo');
  check(title().value === '二次保存', '副本内重做失败');
  await click(save);
  if (!web) await close();
  check(saved().length === 2 && saved()[0].id === copy.id && saved()[0].title === '二次保存', '普通保存改错条目');
  check(JSON.stringify(saved().slice(1)) === snapshot, '原稿已变');

  // 延迟真实图像摘要，切到已保存版本的副本后才放行旧写入。
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  let started = false;
  crypto.subtle.digest = async (algorithm, data) => {
    started = true;
    await gate;
    return digest(algorithm, data);
  };
  type(title(), '不能带入副本');
  await upload(web, 'blue');
  await until(() => started, '未启动存图');
  check(button('另存为')!.disabled, '存图期间允许保存旧图');
  await click(library);
  await click('复制并编辑');
  if (!web) await click('放弃改动');
  const next = draft();
  check(next.title === '二次保存 副本' && next.id !== copy.id && saved().length === 2, '复制误用编辑稿或提前入库');
  release();
  crypto.subtle.digest = digest;
  await wait(750);
  check(draft().id === next.id && draft().summary.referenceImageUrl === newRef, '旧存图或旧草稿晚返回');
  check(!JSON.stringify(localStorage).includes('data:image/'), '本地库内联图片');
}

export async function reopen(web: boolean) {
  const next = draft();
  await mount(web);
  check(title().value === '二次保存 副本' && button('发布到广场'), '刷新没有恢复副本');
  await click(web ? '保存本地' : '校验并保存');
  check(saved().length === 3 && saved()[0].id === next.id, '副本首次保存失败');
  if (!web) await close();

  // 在真实 Canvas 导出最后一步挂起生成结果，切稿后才让渲染器收到它。
  const read = FileReader.prototype.readAsDataURL;
  let finish: (() => void) | undefined;
  FileReader.prototype.readAsDataURL = function (blob) {
    if (blob.type === 'image/png') finish = () => read.call(this, blob);
    else read.call(this, blob);
  };
  window.confirm = () => true;
  await click('导出一图流');
  await until(() => !!finish, '未进入生成图导出阶段');
  FileReader.prototype.readAsDataURL = read;
  if (!web) await close();
  await click(web ? '本地库' : '载入本地');
  await click('复制并编辑');
  if (!web) await click('放弃改动');
  const another = draft();
  check(another.id !== next.id, '生成中切换未完成');
  finish!();
  await wait(750);
  check(!document.querySelector('dialog[open]') && draft().id === another.id
    && draft().summary.referenceImageUrl === next.summary.referenceImageUrl, '旧图或旧预览回灌');
  check(deleteSavedWorkshopLineup(next.id), '删除失败');
}

export async function checkImage() {
  const [copy, original] = saved();
  check(original.cloudCompId === 'published' && original.rounds[14].instruction === '原稿末轮', '原稿投稿或文本变更');
  check(await resolveLineupImageUrl(original.summary.referenceImageUrl) === image('red').toDataURL(), '原图丢失');
  check((await resolveLineupImageUrl(copy.summary.referenceImageUrl)).startsWith('data:image/'), '删除副本后共享图丢失');
}
