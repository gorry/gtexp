import { useEffect, useState } from 'preact/hooks';
import type { TagsResponse } from '../shared/types';
import { api } from './api';

/**
 * 使われているタグの一覧を読み込む（場所の一覧のタグの欄・入力欄の候補）。
 * 画面を開くたび（と reload が変わったとき）に読み直す。読めなければ空のまま（候補が出ないだけにする）
 */
export function useTags(enabled = true, reload: unknown = 0): TagsResponse | null {
  const [tags, setTags] = useState<TagsResponse | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    api
      .tags()
      .then((r) => alive && setTags(r))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [enabled, reload]);
  return tags;
}

/** 入力欄の候補に使う、全部のタグの名前（自分で付けたタグを先に、重なりは除く） */
export function tagNames(tags: TagsResponse | null): string[] {
  if (!tags) return [];
  return [...new Set([...tags.notes, ...tags.lists].map((t) => t.tag))];
}
