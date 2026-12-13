import { useEffect, useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Modal } from "@heroui/react";
import { cn } from "@/lib/utils";
import { PluginIcon } from "./icons";
import type { ModalSize } from "./areas";

/**
 * K0 · F1 插件模态框容器（贡献带 `modal`、或动作返回 `kind: "modal"` 时用）。
 *
 * 四条容器规则（设计文档 §9 F1），逐条对应到实现：
 *   1. **滚动锁** —— 交给 react-aria-components 的 `useModalOverlay`，它内部
 *      `usePreventScroll({ isDisabled: !state.isOpen })`，锁的是 `body`；
 *      宿主不自己写 `overflow: hidden`（那会和它打架：弹窗关掉后页面就滚不动了）。
 *   2. **移动端贴底** —— `placement="bottom"`：`.modal__dialog[data-placement=bottom]{margin-top:auto}`
 *      （量自 `@heroui/styles` 的 `heroui.min.css`），容器列向 flex ⇒ 弹窗贴底；
 *      触屏额外 `pb-0` + `rounded-b-none`，做成底部抽屉。桌面 `placement="center"`。
 *   3. **禁止点外面关闭** —— HeroUI `Modal.Backdrop` 的 `isDismissable` **默认 true**，
 *      必须显式传 `false`；Esc 仍可关（插件弹窗不是危险确认框）。
 *   4. **触屏不自动聚焦** —— RAC 的 `Overlay` 用 `<FocusScope restoreFocus contain>`，
 *      没有任何 autoFocus 开关，打开时焦点会落到对话框里第一个可聚焦元素（多半是输入框）
 *      → 手机上直接弹软键盘。宿主在打开后把焦点从可编辑元素移回对话框本身。
 */

const COARSE_POINTER_QUERY = "(pointer: coarse)";

/** 触屏设备（`pointer: coarse`）。jsdom / SSR 没有 matchMedia ⇒ false（桌面行为）。 */
export function useCoarsePointer(): boolean {
  const [coarse, setCoarse] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(COARSE_POINTER_QUERY);
    const update = () => setCoarse(query.matches);
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);
  return coarse;
}

export interface PluginModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  icon?: string;
  size?: ModalSize;
  children: ReactNode;
  footer?: ReactNode;
  /** 给测试 / 宿主识别用 */
  "data-testid"?: string;
}

export function PluginModal({
  isOpen,
  onClose,
  title,
  icon,
  size = "md",
  children,
  footer,
  "data-testid": testId,
}: PluginModalProps) {
  const { t } = useTranslation();
  const coarse = useCoarsePointer();
  const dialogId = useId();

  // 规则 4：触屏上别让焦点落进输入框（否则软键盘直接顶起来盖住正文）
  useEffect(() => {
    if (!isOpen || !coarse) return;
    const timer = window.setTimeout(() => {
      const dialog = document.querySelector<HTMLElement>(
        `[data-plugin-modal-dialog="${dialogId}"]`,
      );
      if (!dialog) return;
      // RAC `Dialog` 的 props 里没有 tabIndex（只收 aria-* / role / className），
      // 但「把焦点收回对话框本身」需要它可编程聚焦：补一个 tabindex="-1"
      // （不在 Tab 序列里，只给 focus() 用）。
      if (!dialog.hasAttribute("tabindex")) dialog.setAttribute("tabindex", "-1");
      const active = document.activeElement;
      if (active instanceof HTMLElement && dialog.contains(active) && active !== dialog) {
        // 焦点在对话框里但不在对话框本身（多半是输入框）→ 失焦，收回对话框
        active.blur();
      }
      if (document.activeElement === null || !dialog.contains(document.activeElement)) {
        dialog.focus({ preventScroll: true });
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [isOpen, coarse, dialogId]);

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Modal.Backdrop isDismissable={false} data-testid={testId ? `${testId}-backdrop` : undefined}>
        <Modal.Container
          placement={coarse ? "bottom" : "center"}
          scroll="inside"
          size={size}
          className={cn(coarse && "pb-0")}
        >
          <Modal.Dialog
            data-plugin-modal-dialog={dialogId}
            data-testid={testId}
            aria-label={title}
            className={cn("relative outline-none", coarse && "rounded-b-none")}
          >
            <Modal.CloseTrigger aria-label={t("plugin_area.modal.close")} />
            <Modal.Header>
              {icon && (
                <Modal.Icon>
                  <PluginIcon name={icon} className="size-5" />
                </Modal.Icon>
              )}
              <Modal.Heading>{title}</Modal.Heading>
            </Modal.Header>
            <Modal.Body>{children}</Modal.Body>
            {footer && <Modal.Footer>{footer}</Modal.Footer>}
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}
