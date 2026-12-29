import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CommentAuthor } from "./CommentAuthor";
import { ThumbsUpIcon } from "./comments-icons";
import { formatCommentLike, formatCommentTime } from "./comments-utils";
import type { CommentItem as CommentItemType } from "./comments.types";

interface CommentRowProps {
  item: CommentItemType;
  /** 头像边长 px；顶层 40 / 楼中楼 32 */
  avatarSize?: number;
  replies?: ReactNode;
}

/** 单条评论（顶层与楼中楼回复复用）：头像 / 作者 / 时间 / 赞数 / 纯文本正文。 */
export function CommentRow({ item, avatarSize = 40, replies }: CommentRowProps) {
  const { t, i18n } = useTranslation();
  const time = formatCommentTime(item, t);
  const like = formatCommentLike(item, i18n?.language || "zh-CN");

  return (
    <li className="py-3 first:pt-0 last:pb-0">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <CommentAuthor author={item.author} size={avatarSize} />
          {time && (
            <span className="text-[13px] text-muted-foreground">{time}</span>
          )}
        </div>
        {like && (
          <span className="inline-flex shrink-0 items-center gap-1 text-[13px] text-muted-foreground">
            <ThumbsUpIcon className="size-3.5" />
            <span className="tabular-nums">{like}</span>
          </span>
        )}
      </div>
      <p className="mt-1 whitespace-pre-wrap break-words text-[15px] leading-6 text-foreground/80">
        {item.content}
      </p>
      {replies}
    </li>
  );
}
