import { useId } from "react";
import { cn } from "@/lib/utils";

/**
 * 凭证字段（契约 v2 §3.2 credential 类型）。
 *
 * settings.schema 里的 `credential` 字段不落插件 settings，而是按站点存进宿主的站点凭证库
 * （同一站点被多个插件复用）。取值 / 落库都由 SettingsSchemaForm 统一处理，这里只负责渲染一个
 * 对齐旧组件样式的密码输入框（值原样显示 •••••••• 或真实值，取决于宿主回传什么）。
 *
 * 样式刻意沿用旧 `BarkNotifySection` / `PluginSectionForm` 的普通输入框与标签（lead 要求
 * 「截图与旧组件一致」）：HeroUI 的 Input 在这里宽度/边框不自洽，故用同一套 className。
 */
export interface CredentialFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  help?: string;
  disabled?: boolean;
  invalid?: boolean;
}

export function CredentialField({
  label,
  value,
  onChange,
  placeholder,
  help,
  disabled = false,
  invalid = false,
}: CredentialFieldProps) {
  const fieldId = useId();
  return (
    <div className="space-y-1">
      <label htmlFor={fieldId} className="block text-xs text-muted-foreground">
        {label}
      </label>
      <input
        id={fieldId}
        type="password"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        autoComplete="off"
        aria-invalid={invalid || undefined}
        className={cn(
          "w-full rounded-field border border-border bg-surface px-3 py-2 text-sm text-foreground outline-none transition-colors duration-200 focus:border-accent disabled:opacity-60",
          invalid && "border-destructive",
        )}
      />
      {help && <p className="text-[11px] text-muted-foreground/70">{help}</p>}
    </div>
  );
}
