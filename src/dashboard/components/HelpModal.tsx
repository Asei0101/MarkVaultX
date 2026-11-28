import { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Folder as FolderIcon,
  HardDrive,
  Keyboard,
  Lock,
  RefreshCw,
  Search,
  Shield,
  Ticket,
  X,
} from 'lucide-react';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock';
import { isTopmostExternalModal } from '../utils/modalStack';

interface HelpModalProps {
  open: boolean;
  onClose: () => void;
  onOpenTutorial?: () => void;
}

type HelpSectionId =
  | 'all'
  | 'sync'
  | 'organize'
  | 'search'
  | 'vault'
  | 'comiket';

const HELP_TABS: Array<{ id: HelpSectionId; label: string }> = [
  { id: 'all', label: 'すべて' },
  { id: 'sync', label: 'X連携・基本' },
  { id: 'organize', label: '整理・スワイプ' },
  { id: 'search', label: '検索・ステータス' },
  { id: 'vault', label: '保全・同期' },
  { id: 'comiket', label: 'コミケ連携' },
];

const SEARCH_OPERATORS: Array<{ syntax: string; desc: string }> = [
  { syntax: 'A OR B', desc: 'いずれかに一致（大文字 OR / AND に対応）' },
  { syntax: '(A OR B) C', desc: '括弧によるグルーピング（-(...) でグループ除外）' },
  { syntax: '"完全一致"', desc: 'フレーズ完全一致検索' },
  { syntax: '-除外ワード', desc: '指定語・演算子を除外' },
  { syntax: '@username / from:', desc: '投稿者ハンドル指定' },
  { syntax: '#tag / tag:', desc: '#tag は付与タグまたは本文ハッシュタグ、tag: は付与タグのみ' },
  { syntax: 'folder:フォルダ名', desc: '所属フォルダ名で絞り込み' },
  {
    syntax: 'has:media / video / photo / gif / vault / note / quote / link / thread',
    desc: 'メディア種別やメモ・引用・スレッド有無で絞り込み',
  },
  {
    syntax: 'is:unreviewed / reviewed / archived / hidden / vault / quote',
    desc: '整理状態やステータスで絞り込み',
  },
  { syntax: 'after:YYYY-MM-DD / before:YYYY-MM-DD', desc: '投稿日時の範囲指定' },
  { syntax: 'sent:comiket / -sent:comiket', desc: 'コミケツール送信済み／未送信で絞り込み' },
];

export function HelpModal({ open, onClose, onOpenTutorial }: HelpModalProps) {
  useBodyScrollLock(open);
  const [activeTab, setActiveTab] = useState<HelpSectionId>('all');
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape' && isTopmostExternalModal(dialogRef.current)) {
        e.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleSafeClose = () => {
    (document.activeElement as HTMLElement | null)?.blur();
    onClose();
  };

  const showSection = (id: Exclude<HelpSectionId, 'all'>) =>
    activeTab === 'all' || activeTab === id;

  return (
    <div
      onClick={handleSafeClose}
      className="fixed inset-0 z-[75] flex items-center justify-center bg-black/80 p-4"
    >
      <div
        ref={dialogRef}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="MarkVault X ヘルプ・仕様ガイド"
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[#26262C] bg-[#141418] text-[#F4F4F6] shadow-2xl"
      >
        {/* ヘッダー */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#26262C] bg-[#0A0A0C]/70 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-[#3B82F6]" />
            <h2 className="text-sm font-bold">
              MarkVault X ヘルプ ＆ 機能仕様
            </h2>
          </div>
          <div className="flex items-center gap-2">
            {onOpenTutorial && (
              <button
                type="button"
                onClick={() => {
                  handleSafeClose();
                  onOpenTutorial();
                }}
                className="rounded-lg border border-[#3B82F6]/40 bg-[#3B82F6]/15 px-2.5 py-1 text-[11px] font-semibold text-[#93C5FD] transition hover:bg-[#3B82F6]/25"
              >
                チュートリアルを起動
              </button>
            )}
            <button
              type="button"
              onClick={handleSafeClose}
              aria-label="閉じる"
              className="rounded-lg p-1 text-[#8E8E98] hover:bg-[#26262C] hover:text-[#F4F4F6]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* カテゴリタブ */}
        <div className="flex flex-wrap gap-1.5 border-b border-[#26262C] bg-[#0A0A0C]/40 px-5 py-2.5">
          {HELP_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`rounded-full px-3 py-1 text-[11px] font-semibold transition ${
                activeTab === tab.id
                  ? 'bg-[#3B82F6] text-white'
                  : 'border border-[#26262C] bg-[#141418] text-[#8E8E98] hover:text-[#F4F4F6]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* 本文 */}
        <div className="space-y-6 overflow-y-auto px-5 py-5 text-xs leading-relaxed">
          {showSection('sync') && (
            <section className="space-y-3">
              <h3 className="inline-flex items-center gap-1.5 text-xs font-bold tracking-wider text-[#93C5FD] uppercase">
                <RefreshCw className="h-3.5 w-3.5" />
                1. X 連携・自動取り込み・複数アカウント
              </h3>
              <div className="space-y-2 rounded-xl border border-[#26262C] bg-[#0A0A0C]/70 p-4 text-[#D4D4D8]">
                <p>
                  <strong className="text-[#F4F4F6]">自動傍受・全件同期：</strong>{' '}
                  X の <code className="rounded bg-[#141418] px-1 py-0.5 text-[11px]">/i/bookmarks</code> や{' '}
                  <code className="rounded bg-[#141418] px-1 py-0.5 text-[11px]">/i/history</code> を開くと GraphQL レスポンスを自動で読み取り、ログイン中アカウントごとに IndexedDB へ保存します。画面右下のウィジェットから「全件同期 / 同期停止」を実行すると、過去のブックマークも自動スクロールで一括取得できます。
                </p>
                <p>
                  <strong className="text-[#F4F4F6]">X 上クイック整理ポップアップ：</strong>{' '}
                  X 上でブックマークを実行した瞬間、画面右下に整理ポップアップが表示されます。最近使用／多い順／カスタム順でのフォルダ・タグ付け、かな・ローマ字検索での絞り込みと新規作成、整理済み切替が可能です。
                </p>
                <p>
                  <strong className="text-[#F4F4F6]">ブックマーク解除時の保護：</strong>{' '}
                  X 側でブックマークを解除しても MarkVault X 側のデータは自動削除されず、削除するかどうかを確認するポップアップが表示されます（ローカル保全優先）。
                </p>
                <p>
                  <strong className="text-[#F4F4F6]">複数アカウント & 一覧・詳細操作：</strong>{' '}
                  ポスト実体・サムネ・Vault メディアは全アカウントで共有しつつ、整理データはアカウント別に分離します（全アカウント共通フォルダ/タグも作成可能）。一覧カードを長押し（またはチェック）すると複数選択モードに入り、一括操作バーが利用できます。画像・動画・引用メディアはクリックでライトボックス拡大表示でき、一覧・詳細・メモ操作は <kbd className="rounded border border-[#2E2E36] bg-[#141418] px-1 text-[10px]">Ctrl+Z</kbd> で元に戻せます。
                </p>
              </div>
            </section>
          )}

          {showSection('organize') && (
            <section className="space-y-3">
              <h3 className="inline-flex items-center gap-1.5 text-xs font-bold tracking-wider text-[#93C5FD] uppercase">
                <FolderIcon className="h-3.5 w-3.5" />
                2. フォルダ・タグ自動化・スワイプ仕分け
              </h3>
              <div className="space-y-2 rounded-xl border border-[#26262C] bg-[#0A0A0C]/70 p-4 text-[#D4D4D8]">
                <p>
                  <strong className="text-[#F4F4F6]">長押し / 右クリック編集 & 並び替え：</strong>{' '}
                  フォルダ一覧・タグ一覧の各項目は、長押しまたは右クリックで編集・削除・ドラッグ並び替えモードになります。
                </p>
                <p>
                  <strong className="text-[#F4F4F6]">タグとフォルダの自動関連付け：</strong>{' '}
                  タグ編集画面・フォルダ編集画面のどちらからでも双方向に自動分類を設定でき、変更は保存ボタンなしで即時保存されます（外側クリック／Esc で閉じる）。既に関連タグが付いている未分類ポストへの一括反映にも対応しています。
                </p>
                <p>
                  <strong className="text-[#F4F4F6]">フォルダ連動の自動保存（🔒）：</strong>{' '}
                  フォルダ設定で「自動ローカル保存」を有効にすると、そのフォルダに分類した瞬間にフル解像度画像・MP4 動画を Media Vault へ自動保全します。
                </p>
                <p>
                  <strong className="text-[#F4F4F6]">スワイプ仕分けワークスペース：</strong>{' '}
                  上下左右の 4 方向ボタンを長押し／右クリックすると、各方向に割り当てるフォルダ・タグ・アクションをアカウント別に変更できます。フォルダ欄ではタイルクリックで即振り分け、右上「+」で複数同時付与、「大 / 中 / 小」でサイズ変更が可能です。
                </p>
                <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-[#8E8E98]">
                  <Keyboard className="h-3.5 w-3.5 text-[#3B82F6]" />
                  <span>キーボード：</span>
                  <span><kbd className="rounded border border-[#2E2E36] bg-[#141418] px-1.5 py-0.5 text-[#F4F4F6]">← → ↑ ↓</kbd> 4方向スワイプ</span>
                  <span><kbd className="rounded border border-[#2E2E36] bg-[#141418] px-1.5 py-0.5 text-[#F4F4F6]">1〜9</kbd> タグ切替</span>
                  <span><kbd className="rounded border border-[#2E2E36] bg-[#141418] px-1.5 py-0.5 text-[#F4F4F6]">Z</kbd> Undo</span>
                </div>
              </div>
            </section>
          )}

          {showSection('search') && (
            <section className="space-y-3">
              <h3 className="inline-flex items-center gap-1.5 text-xs font-bold tracking-wider text-[#93C5FD] uppercase">
                <Search className="h-3.5 w-3.5" />
                3. Power Search・かな/ローマ字・ステータス管理
              </h3>
              <div className="space-y-3 rounded-xl border border-[#26262C] bg-[#0A0A0C]/70 p-4 text-[#D4D4D8]">
                <p>
                  フォルダ・タグ検索はひらがな／カタカナ／ローマ字（ヘボン式・訓令式）・全角半角正規化に対応。よく使う条件は「スマートフォルダ」として保存できます。
                </p>
                <div className="overflow-hidden rounded-lg border border-[#26262C]">
                  <table className="w-full text-left text-[11px]">
                    <thead className="bg-[#141418] text-[#8E8E98]">
                      <tr>
                        <th className="px-3 py-2 font-semibold">検索演算子</th>
                        <th className="px-3 py-2 font-semibold">説明</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#26262C]/70">
                      {SEARCH_OPERATORS.map((op) => (
                        <tr key={op.syntax}>
                          <td className="px-3 py-1.5 font-mono text-[#93C5FD]">
                            {op.syntax}
                          </td>
                          <td className="px-3 py-1.5 text-[#D4D4D8]">
                            {op.desc}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex items-start gap-2 rounded-lg border border-[#26262C] bg-[#141418]/80 p-3 text-[11px]">
                  <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                  <p>
                    <strong>アーカイブ / 非表示 / ゴミ箱：</strong> 非表示にした項目は「設定 → 詳細・プライバシー」から一時表示でき、リロードやタブを閉じると自動で OFF に戻ります。削除時はまずゴミ箱へ移動し、設定または通知トーストから X 本体のブックマーク解除も実行できます。
                  </p>
                </div>
              </div>
            </section>
          )}

          {showSection('vault') && (
            <section className="space-y-3">
              <h3 className="inline-flex items-center gap-1.5 text-xs font-bold tracking-wider text-[#10B981] uppercase">
                <HardDrive className="h-3.5 w-3.5" />
                4. 3 層メディア保全・バックアップ・共有フォルダ同期
              </h3>
              <div className="space-y-2 rounded-xl border border-[#26262C] bg-[#0A0A0C]/70 p-4 text-[#D4D4D8]">
                <p>
                  <strong className="text-[#F4F4F6]">① WebP サムネイルキャッシュ（IndexedDB）：</strong>{' '}
                  取得時に長辺 600px の軽量 WebP を自動生成し、一覧表示を高速化。元画像が 404 になってもキャッシュから表示します。
                </p>
                <p>
                  <strong className="text-[#F4F4F6]">② Media Vault（OPFS）：</strong>{' '}
                  フル解像度画像（<code className="rounded bg-[#141418] px-1 py-0.5 text-[11px]">name=orig</code>）および最高ビットレート MP4 動画を拡張機能専用の OPFS 領域へ保存します。引用ポストのメディアも保全対象です。
                </p>
                <p>
                  <strong className="text-[#F4F4F6]">③ 通常ダウンロード & バックアップ：</strong>{' '}
                  設定したファイル名テンプレートでの単体／一括 ZIP ダウンロード、13 列 CSV（19 桁 Tweet ID 破損の URL 自動復元対応）、JSON、Media Vault 実体込みの完全バックアップ ZIP（書き出し・復元）に対応します。
                </p>
                <p>
                  <strong className="text-[#F4F4F6]">ローカル共有フォルダ自動同期：</strong>{' '}
                  Google Drive 同期フォルダや OneDrive 等を指定すると、起動時・データ変更検知時（約 4 秒デバウンス）・約 3 分ごとの定期実行で複数端末間を自動差分マージします。
                </p>
              </div>
            </section>
          )}

          {showSection('comiket') && (
            <section className="space-y-3">
              <h3 className="inline-flex items-center gap-1.5 text-xs font-bold tracking-wider text-[#10B981] uppercase">
                <Ticket className="h-3.5 w-3.5" />
                5. コミケツール連携仕様（Comiket Planner）
              </h3>
              <div className="space-y-2 rounded-xl border border-[#26262C] bg-[#0A0A0C]/70 p-4 text-[#D4D4D8]">
                <p>
                  ローカルで稼働する購入計画ツール（<code className="rounded bg-[#141418] px-1 py-0.5 text-[11px]">Comiket Planner</code>、標準 URL：<code className="rounded bg-[#141418] px-1 py-0.5 text-[11px]">http://localhost:3456</code>）へ、お品書き画像実体付きでブックマークを送信する機能です。
                </p>
                <ul className="list-disc space-y-1.5 pl-5">
                  <li>
                    <strong className="text-[#F4F4F6]">権限と疎通確認：</strong>{' '}
                    初回有効化時に <code className="rounded bg-[#141418] px-1 py-0.5 text-[11px]">optional_host_permissions</code>（localhost / 127.0.0.1）を要求し、<code className="rounded bg-[#141418] px-1 py-0.5 text-[11px]">GET &#123;baseUrl&#125;/api/health</code> で接続状態と <code className="rounded bg-[#141418] px-1 py-0.5 text-[11px]">activeEvent</code> をヘッダーランプに表示します。
                  </li>
                  <li>
                    <strong className="text-[#F4F4F6]">3 通りの送信トリガー：</strong>{' '}
                    ① 単体送信（カード／詳細）、② 一括送信（選択バー／絞り込み結果）、③ フォルダ連動自動送信（フォルダ設定で 🎫 を ON にすると分類時にバックグラウンド送信）。
                  </li>
                  <li>
                    <strong className="text-[#F4F4F6]">R18 画像取得 & 動的チャンク分割：</strong>{' '}
                    OPFS Vault → Background 直接 fetch（R18 画像対応）→ サムネキャッシュの優先順で生 Base64 化し、1 リクエスト最大 10 件または 25MB 以内で自動チャンク分割して <code className="rounded bg-[#141418] px-1 py-0.5 text-[11px]">POST &#123;baseUrl&#125;/api/import/bookmarks</code> へ送信します。
                  </li>
                  <li>
                    <strong className="text-[#F4F4F6]">送信済管理 & 画像同梱 ZIP：</strong>{' '}
                    送信完了ポストには <code className="rounded bg-[#141418] px-1 py-0.5 text-[11px]">🎫</code> バッジが付き、<code className="rounded bg-[#141418] px-1 py-0.5 text-[11px]">sent:comiket</code> / <code className="rounded bg-[#141418] px-1 py-0.5 text-[11px]">-sent:comiket</code> で未送信分だけを抽出可能。サーバー未起動時向けに <code className="rounded bg-[#141418] px-1 py-0.5 text-[11px]">bundle.json</code>＋画像一式をまとめた画像同梱 ZIP エクスポートにも対応しています。
                  </li>
                </ul>
              </div>
            </section>
          )}
        </div>

        {/* フッター */}
        <div className="flex items-center justify-between border-t border-[#26262C] bg-[#0A0A0C]/60 px-5 py-3">
          <span className="inline-flex items-center gap-1.5 text-[11px] text-[#8E8E98]">
            <Lock className="h-3 w-3 text-[#10B981]" />
            Local-First & Privacy
          </span>
          <button
            type="button"
            onClick={handleSafeClose}
            className="rounded-lg bg-[#3B82F6] px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-[#2563EB]"
          >
            閉じる
          </button>
        </div>
      </div>
    </div>
  );
}
