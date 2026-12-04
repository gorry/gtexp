import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { PlaceNote } from '../../shared/types';
import { api } from '../api';
import { tagNames, useTags } from '../tags';

/** "#ラーメン #出張" → ["ラーメン", "出張"]（空白・カンマ・読点で区切り、先頭の # は外す。# を付け忘れた語もタグにする） */
export function parseTags(text: string): string[] {
  return [...new Set(text.split(/[,、\s]+/).map((t) => t.replace(/^[#＃]+/, '').trim()).filter(Boolean))];
}

/** タグを「#タグ」の形で出す（空白は _ に） */
export function hashtag(tag: string): string {
  return `#${tag.trim().replace(/\s+/g, '_')}`;
}

/** 候補の上限（多すぎると選びにくい） */
const SUGGEST_MAX = 30;
let datalistSeq = 0;

/**
 * 複数のタグを並べて書く欄の候補。いま打っている最後の語を、使われているタグで補った「欄の中身全体」を返す
 * （候補はブラウザーが欄の中身全体で選ぶため、前に書いたタグも付けておく）。すでに書いたタグは出さない
 */
export function tagSuggestions(text: string, all: string[]): string[] {
  const m = text.match(/^([\s\S]*?)(\S*)$/)!;
  const head = m[1] && !/[,、\s]$/.test(m[1]) ? `${m[1]} ` : m[1];
  const typing = m[2].replace(/^[#＃]+/, '');
  const used = new Set(parseTags(m[1]));
  return all
    .filter((t) => !used.has(t) && t !== typing && t.toLowerCase().includes(typing.toLowerCase()))
    .slice(0, SUGGEST_MAX)
    .map((t) => `${head}${hashtag(t)} `);
}

interface Props {
  placeId: string;
  note: PlaceNote | null;
  onSaved: (note: PlaceNote) => void;
  onCancel: () => void;
}

/** 場所に自分で付ける名前・メモ・タグの入力欄。同じ placeId のすべての記録に付く */
export function NoteForm({ placeId, note, onSaved, onCancel }: Props) {
  const [name, setName] = useState(note?.name ?? '');
  const [memo, setMemo] = useState(note?.memo ?? '');
  const [tags, setTags] = useState((note?.tags ?? []).map(hashtag).join(' '));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => nameInput.current?.focus(), []);
  const listId = useMemo(() => `note-tags-${++datalistSeq}`, []);
  const tagData = useTags();
  const allTags = useMemo(() => tagNames(tagData), [tagData]);
  const suggestions = useMemo(() => tagSuggestions(tags, allTags), [tags, allTags]);
  // 登録済みのタグ（自分で付けたもの、件数の多い順）。押すと欄に追加し、もう一度押すと削除する
  const ownTags = useMemo(() => (tagData?.notes ?? []).map((t) => t.tag), [tagData]);
  const current = useMemo(() => new Set(parseTags(tags)), [tags]);
  const toggle = (tag: string) => {
    const list = parseTags(tags);
    const next = list.includes(tag) ? list.filter((t) => t !== tag) : [...list, tag];
    setTags(next.map(hashtag).join(' '));
  };

  const save = async (e: Event) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      onSaved(await api.saveNote(placeId, { name: name.trim(), memo: memo.trim(), tags: parseTags(tags) }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form class="note-form" onSubmit={save} onClick={(e) => e.stopPropagation()}>
      <input ref={nameInput} value={name} onInput={(e) => setName(e.currentTarget.value)} placeholder="名前（例：〇〇食堂）" />
      <textarea value={memo} onInput={(e) => setMemo(e.currentTarget.value)} placeholder="メモ" rows={2} />
      <input value={tags} onInput={(e) => setTags(e.currentTarget.value)} placeholder="タグ（例：#ラーメン #出張）" list={listId} autocomplete="off" />
      <datalist id={listId}>
        {suggestions.map((s) => (
          <option value={s} />
        ))}
      </datalist>
      {ownTags.length > 0 && (
        <div class="chips note-form-tags" aria-label="登録済みのタグ">
          {ownTags.map((t) => (
            <button type="button" class={`chip-btn${current.has(t) ? ' on' : ''}`} aria-pressed={current.has(t)} onClick={() => toggle(t)}>
              {hashtag(t)}
            </button>
          ))}
        </div>
      )}
      <div class="note-form-buttons">
        <button type="submit" disabled={saving}>保存</button>
        <button type="button" class="text-btn" onClick={onCancel}>キャンセル</button>
        <span class="muted">この場所のすべての訪問履歴に反映されます</span>
      </div>
      {error && <p class="error">{error}</p>}
    </form>
  );
}

export function TagList({ tags }: { tags: string[] }) {
  if (!tags.length) return null;
  return (
    <span class="tags">
      {tags.map((t) => (
        <a class="tag" href={`#/places?q=${encodeURIComponent(hashtag(t))}`} onClick={(e) => e.stopPropagation()}>
          {hashtag(t)}
        </a>
      ))}
    </span>
  );
}

/** 元データにない、経路から推定した立ち寄り */
export function EstimatedChip() {
  return (
    <span class="chip" title="移動経路とラベル付きの場所から推定された立ち寄り履歴です">
      推定
    </span>
  );
}
