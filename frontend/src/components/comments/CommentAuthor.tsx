import { useTranslation } from "react-i18next";
import { isSafeUrl } from "@/lib/url";
import { cn } from "@/lib/utils";
import { FeedAvatar } from "@/components/ui/feed-avatar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { CommentAuthor as CommentAuthorType } from "./comments.types";

interface CommentAuthorProps {
  author: CommentAuthorType;
  /** 头像边长 px；顶层 40 / 楼中楼 32 */
  size?: number;
  className?: string;
}

/**
 * 评论作者：头像 + 名字。`profileUrl` 合法（http/https）时整组包裹成新标签外链；
 * 无主页标识时头像与名字都是静态元素，不可点、无 hover 下划线、无 tooltip。
 * 顶层评论与楼中楼回复共用本组件。
 */
export function CommentAuthor({ author, size = 40, className }: CommentAuthorProps) {
  const { t } = useTranslation();

  const safeProfile =
    author.profileUrl && isSafeUrl(author.profileUrl) ? author.profileUrl : undefined;
  const avatarUrl =
    author.avatarUrl && isSafeUrl(author.avatarUrl) ? author.avatarUrl : undefined;

  const avatar = (
    <FeedAvatar
      src={avatarUrl}
      size={size}
      rounded="circle"
      alt={author.name}
      referrerPolicy="no-referrer"
      className="object-cover"
    />
  );

  const name = (
    <span className="min-w-0 truncate text-sm font-medium text-foreground">
      {author.name}
    </span>
  );

  if (!safeProfile) {
    return (
      <div
        data-slot="comment-author"
        className={cn("flex min-w-0 items-center gap-2.5", className)}
      >
        {avatar}
        {name}
      </div>
    );
  }

  const link = (
    <a
      data-slot="comment-author-link"
      href={safeProfile}
      target="_blank"
      rel="noopener noreferrer"
      className="flex min-w-0 items-center gap-2.5 rounded-sm transition-colors hover:underline underline-offset-2"
    >
      {avatar}
      {name}
    </a>
  );

  return (
    <div data-slot="comment-author" className={cn("flex min-w-0 items-center", className)}>
      <Tooltip>
        <TooltipTrigger asChild>{link}</TooltipTrigger>
        <TooltipContent>{t("comments.author_profile_tooltip")}</TooltipContent>
      </Tooltip>
    </div>
  );
}
