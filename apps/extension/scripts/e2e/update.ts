import fs from 'node:fs';
import path from 'node:path';
import { MUTABLE_WORDS } from '../lib/fixtures';
import { Browser, TMP, findRecord, log, searchIds, until, type PageResult } from './context';

/**
 * «Обновить закладку»: mutable.html отдаёт новый текст при каждой загрузке.
 * Сохранить (+ «зачем») → перезагрузить → нажать → «Уже в памяти» → «Обновить» → новые текст и миниатюра,
 * старого файла миниатюры нет, старая фраза не находится, новая — находится, «зачем» на месте.
 */
export async function updateCheck(b: Browser): Promise<PageResult> {
  const url = b.fx.url('mutable.html');
  const handle = await b.openTab(url, 800);
  const r: PageResult = { id: 'update', url, via: 'кнопка → «Уже в памяти» → «Обновить закладку»', ok: false };
  try {
    const firstWord = await b.content<string>(`return document.body.textContent.match(/${MUTABLE_WORDS.join('|')}/)[0];`);
    await b.clickButton();
    const saved = await b.waitPopup(20_000);
    await b.popupTypeWhy('Проверить обновление закладки', true);
    const before = await until(async () => {
      const x = await findRecord(url);
      return x?.why ? x : null;
    }, 10_000);
    await b.closePopup().catch(() => undefined);
    const thumbsDir = path.join(TMP, 'home/data/thumbs');
    const oldThumb = before?.thumbUrl?.split('/').pop() ?? null;
    const oldFileBefore = oldThumb ? fs.existsSync(path.join(thumbsDir, oldThumb)) : false;

    await b.reload(1000);
    const secondWord = await b.content<string>(`return document.body.textContent.match(/${MUTABLE_WORDS.join('|')}/)[0];`);
    await b.clickButton();
    const exists = await b.waitPopup(20_000);
    const t0 = Date.now();
    await b.popupClick('update');
    const updated = await b.waitPopup(30_000);
    r.ms = Date.now() - t0;
    const badge = await b.buttonState();
    const after = await findRecord(url);
    const newThumb = after?.thumbUrl?.split('/').pop() ?? null;
    r.recordId = after?.id;
    r.popup = updated.status;
    r.badge = badge.badge;
    r.title = badge.title;
    r.checks = {
      firstStatus: saved.status,
      existsStatus: exists.status,
      existsSince: exists.since,
      updatedStatus: updated.status,
      badge: `${badge.badge} ${badge.title}`,
      sameRecord: Boolean(before && after && before.id === after.id),
      firstWord,
      secondWord,
      textIsNew: Boolean(after?.text.includes(secondWord) && !after.text.includes(firstWord)),
      titleIsNew: Boolean(after?.title.includes('версия 2')),
      thumbChanged: Boolean(oldThumb && newThumb && oldThumb !== newThumb),
      oldThumbFileBefore: oldFileBefore,
      oldThumbFileGone: oldThumb ? !fs.existsSync(path.join(thumbsDir, oldThumb)) : false,
      newThumbFile: newThumb ? fs.existsSync(path.join(thumbsDir, newThumb)) : false,
      oldPhraseFinds: before ? (await searchIds(firstWord)).includes(before.id) : null,
      newPhraseFinds: after ? (await searchIds(secondWord)).includes(after.id) : null,
      whyKept: after?.why ?? null,
      updatedAt: after?.updatedAt ?? null,
    };
    const c = r.checks;
    r.ok =
      c.existsStatus === 'Уже в памяти' &&
      c.updatedStatus === 'Обновлено' &&
      c.sameRecord === true &&
      c.textIsNew === true &&
      c.thumbChanged === true &&
      c.oldThumbFileBefore === true &&
      c.oldThumbFileGone === true &&
      c.newThumbFile === true &&
      c.oldPhraseFinds === false &&
      c.newPhraseFinds === true &&
      c.whyKept === 'Проверить обновление закладки';
    log(`обновление: ${JSON.stringify(r.checks)}`);
    return r;
  } finally {
    await b.closePopup().catch(() => undefined);
    await b.closeTab(handle);
  }
}
