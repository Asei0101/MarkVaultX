import { memo, useEffect, useRef, useState } from 'react';
import { ImageOff, Play } from 'lucide-react';
import { readVaultFile } from '../../db/opfsVault';
import { useThumbnailUrl } from '../hooks/useThumbnailUrl';
import type { MediaVaultMeta, QuotedPost } from '../../types';

interface QuotedMediaPreviewProps {
  quotedPost: QuotedPost;
  vaultMeta?: MediaVaultMeta | null;
  size?: 'sm' | 'md';
  onClick?: (e: React.MouseEvent<HTMLDivElement>) => void;
}

/**
 * 引用ポストの枠内右側に表示する正方形メディアプレビュー。
 */
export const QuotedMediaPreview = memo(function QuotedMediaPreview({
  quotedPost,
  vaultMeta = null,
  size = 'sm',
  onClick,
}: QuotedMediaPreviewProps) {
  const mediaList = quotedPost.media ?? [];
  const firstMedia = mediaList[0] ?? null;

  const { src: thumbSrc } = useThumbnailUrl(
    quotedPost.id,
    firstMedia?.index ?? 0,
    firstMedia ? firstMedia.thumbnailUrl || firstMedia.url : '',
    vaultMeta
      ? {
          vaultKey: vaultMeta.key,
          mediaType: firstMedia?.type,
        }
      : undefined,
  );
  const [vaultUrl, setVaultUrl] = useState<string | null>(null);
  const [imgError, setImgError] = useState(false);
  const vaultUrlRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const revoke = () => {
      if (vaultUrlRef.current) {
        URL.revokeObjectURL(vaultUrlRef.current);
        vaultUrlRef.current = null;
      }
    };

    revoke();
    setVaultUrl(null);

    if (!firstMedia || firstMedia.type !== 'photo' || !vaultMeta) {
      return revoke;
    }

    void readVaultFile(vaultMeta.opfsPath).then((file) => {
      if (cancelled || !file) return;
      const objUrl = URL.createObjectURL(file);
      vaultUrlRef.current = objUrl;
      setVaultUrl(objUrl);
    });

    return () => {
      cancelled = true;
      revoke();
    };
  }, [firstMedia?.index, firstMedia?.type, vaultMeta?.opfsPath]);

  if (!firstMedia) return null;

  const isVideo =
    firstMedia.type === 'video' || firstMedia.type === 'animated_gif';
  const sizeClass = size === 'md' ? 'h-20 w-20 sm:h-24 sm:w-24' : 'h-16 w-16';
  const resolvedSrc = vaultUrl || thumbSrc;

  useEffect(() => {
    setImgError(false);
  }, [resolvedSrc]);

  return (
    <div
      onClick={onClick}
      className={`relative shrink-0 overflow-hidden rounded-lg border border-[#26262C] bg-[#141418] ${sizeClass} ${
        onClick
          ? 'cursor-zoom-in transition hover:border-[#3B82F6]/70 hover:brightness-105'
          : ''
      }`}
    >
      {!resolvedSrc || imgError ? (
        <div className="flex h-full w-full items-center justify-center bg-[#141418] text-[#8E8E98]/70">
          <ImageOff className="h-4 w-4" />
        </div>
      ) : (
        <img
          src={resolvedSrc}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setImgError(true)}
          className="h-full w-full object-cover"
        />
      )}
      {isVideo && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/25">
          <div className="flex h-6 w-6 items-center justify-center rounded-full bg-black/70 text-white">
            <Play className="ml-0.5 h-3 w-3 fill-current" />
          </div>
        </div>
      )}
      {mediaList.length > 1 && (
        <span className="pointer-events-none absolute top-1 right-1 rounded bg-black/75 px-1 py-0.5 text-[10px] font-semibold text-white tabular-nums">
          +{mediaList.length - 1}
        </span>
      )}
    </div>
  );
});
