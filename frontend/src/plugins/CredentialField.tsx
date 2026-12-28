import { useId } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import type { PluginCredentialAccount } from "./api";
import {
  credentialAccountInitials,
  credentialAccountMeta,
  credentialAccountName,
} from "./credential-display";

/**
 * 凭证字段（契约 v2 §3.2 credential 类型）。
 *
 * settings.schema 里的 `credential` 字段不落插件 settings，而是按站点存进宿主的站点凭证库
 * （同一站点被多个插件复用）。设置项结构：设置项名称 → 说明 → 已保存账号单选列表 → 粘贴新凭证输入框。
 * 输入框永远不显示已保存凭证明文；粘贴新值并保存会加入凭证库并切换为这个插件使用的账号。
 */
export interface CredentialFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  help?: string;
  disabled?: boolean;
  invalid?: boolean;
  /** 多行（Cookie 等长文本）；默认单行密码框 */
  multiline?: boolean;
  /** textarea 行数（multiline 时生效，缺省 3） */
  rows?: number;
  /** 该站点凭证库里已保存的账号（来自宿主凭证库） */
  accounts?: PluginCredentialAccount[];
  /** 当前插件在该站点选择的账号 id；缺省用站点默认账号 */
  selectedAccountId?: string;
  /** 选择/切换该插件使用的账号（立即保存，不需要点表单保存） */
  onSelectAccount?: (accountId: string) => void;
  /** 正在切换账号 */
  selectingAccount?: boolean;
  /** 凭证权限/接口错误提示（如插件未获 credentials 授权） */
  credentialError?: string;
}

export function CredentialField({
  label,
  value,
  onChange,
  placeholder,
  help,
  disabled = false,
  invalid = false,
  multiline = false,
  rows = 3,
  accounts = [],
  selectedAccountId,
  onSelectAccount,
  selectingAccount = false,
  credentialError,
}: CredentialFieldProps) {
  const { t } = useTranslation();
  const fieldId = useId();
  const fieldClass = cn(
    "w-full rounded-field border border-border bg-surface px-3 py-2 text-sm text-foreground outline-none transition-colors duration-200 focus:border-accent disabled:opacity-60",
    invalid && "border-destructive",
  );
  const selectedId =
    selectedAccountId && accounts.some((account) => account.id === selectedAccountId)
      ? selectedAccountId
      : accounts.find((account) => account.primary)?.id ?? "";

  return (
    <div className="space-y-3">
      <div>
        <label htmlFor={fieldId} className="block text-sm font-medium text-foreground">
          {label}
          {invalid && (
            <span className="ml-0.5 text-destructive" aria-hidden="true">
              *
            </span>
          )}
        </label>
        {help && (
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{help}</p>
        )}
      </div>

      {credentialError && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs leading-relaxed text-destructive"
        >
          {credentialError}
        </div>
      )}

      {accounts.length > 0 && (
        <div>
          <div className="mb-1.5 text-[11px] text-muted-foreground">
            {t("plugins.credential_saved_accounts")}
          </div>
          <div
            className="overflow-hidden rounded-xl border border-border bg-card"
            role="radiogroup"
            aria-label={t("plugins.credential_saved_accounts")}
          >
            {accounts.map((account) => {
              const active = account.id === selectedId;
              const displayName = credentialAccountName(
                account,
                t("plugins.credential_unnamed_account"),
              );
              const meta = credentialAccountMeta(account, displayName, t);
              return (
                <button
                  key={account.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={disabled || selectingAccount || !onSelectAccount}
                  onClick={() => {
                    if (!active) onSelectAccount?.(account.id);
                  }}
                  className={cn(
                    "flex min-h-[52px] w-full items-center gap-2.5 px-3 py-2 text-left transition-colors",
                    "border-b border-border/60 last:border-b-0",
                    active ? "bg-accent/5" : "hover:bg-item-hover",
                    "disabled:cursor-default disabled:opacity-60",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "flex size-4 shrink-0 items-center justify-center rounded-full border",
                      active ? "border-accent bg-accent" : "border-border",
                    )}
                  >
                    {active && <span className="size-1.5 rounded-full bg-accent-foreground" />}
                  </span>
                  {account.avatar ? (
                    <img
                      src={account.avatar}
                      alt=""
                      className="size-7 shrink-0 rounded-full bg-muted object-cover"
                      referrerPolicy="no-referrer"
                    />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[10px] font-semibold text-primary"
                    >
                      {credentialAccountInitials(displayName)}
                    </span>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 text-[13px] font-medium text-foreground">
                      <span className="truncate">{displayName}</span>
                      {account.primary && (
                        <span className="inline-flex h-[18px] shrink-0 items-center rounded-md bg-primary px-1.5 text-[10px] font-medium text-primary-foreground">
                          {t("credentials.default_badge")}
                        </span>
                      )}
                    </span>
                    {meta && (
                      <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                        {meta}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div>
        {multiline ? (
          <textarea
            id={fieldId}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            placeholder={placeholder}
            disabled={disabled}
            rows={rows}
            autoComplete="off"
            aria-invalid={invalid || undefined}
            className={cn(fieldClass, "resize-y")}
          />
        ) : (
          <input
            id={fieldId}
            type="password"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            placeholder={placeholder}
            disabled={disabled}
            autoComplete="off"
            aria-invalid={invalid || undefined}
            className={fieldClass}
          />
        )}
        <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
          {t("plugins.credential_paste_hint")}
        </p>
      </div>
    </div>
  );
}