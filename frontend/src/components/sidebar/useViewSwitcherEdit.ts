import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { isAppearanceViewType } from "@/lib/appearance-view-types";
import type { AppearanceViewType } from "@/types/settings";

/** 长按多久进入抖动编辑态 */
export const VIEW_SWITCHER_LONG_PRESS_MS = 480;
/** 长按判定期间手指/鼠标允许的抖动位移，超过就当成滚动/普通拖动放弃长按 */
const PRESS_MOVE_TOLERANCE_PX = 8;

type EditSource = "classic" | "board" | "trigger";

interface PressState {
  pointerId: number;
  source: EditSource;
  type: AppearanceViewType | null;
  startX: number;
  startY: number;
  timer: number | null;
  /** 长按等待期间挂在 window 上的 pointerup / pointercancel / blur 清理 */
  cleanup: (() => void) | null;
}

interface DragState {
  pointerId: number;
  type: AppearanceViewType;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  /** 进入拖动时各槽位的屏幕矩形（槽位数量/尺寸固定，实时重排也用这份快照做命中） */
  slotRects: DOMRect[] | null;
  /** 是否发生过实际位移（用于区分「点一下恢复隐藏项」和「拖动后松手」） */
  moved: boolean;
}

export interface GhostTileState {
  type: AppearanceViewType;
  rect: { left: number; top: number; width: number; height: number };
}

function toGhostRect(rect: DOMRect): GhostTileState["rect"] {
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
  };
}

export interface ViewSwitcherEditOptions {
  /** 当前可见视图（已排除无回调的收藏） */
  visibleTypes: AppearanceViewType[];
  /** 全部可选一级视图的完整顺序（含隐藏项）；缺省时等于 visibleTypes */
  allTypes: AppearanceViewType[];
  /** 编辑态提交：可见列表（按完整顺序过滤）+ 完整顺序 */
  onUpdateViewLayout?: (
    visibleTypes: AppearanceViewType[],
    viewOrder: AppearanceViewType[],
  ) => void;
  /** 面板样式下长按触发条：打开视图面板并进入编辑态 */
  onTriggerLongPress?: () => void;
}

/**
 * 第一栏视图切换器的「长按抖动编辑态」：
 * - 长按任一视图项（经典瓦片 / 面板面板 / 面板触发条）进入编辑态；
 * - 编辑态内拖动瓦片实时换位（槽位固定，按落点槽位序号重排），换位用 FLIP 动画过渡；
 * - 隐藏项原地变灰但仍可拖动排序；右上角按钮隐藏/恢复视图（至少保留一个可见视图）；
 * - 键盘：F2 / ContextMenu 进入编辑态，编辑瓦片方向键换位；
 * - 点空白处 / Esc 退出编辑态。
 */
export function useViewSwitcherEdit({
  visibleTypes,
  allTypes,
  onUpdateViewLayout,
  onTriggerLongPress,
}: ViewSwitcherEditOptions): {
  editing: boolean;
  editOrder: AppearanceViewType[];
  hiddenSet: Set<AppearanceViewType>;
  draggingType: AppearanceViewType | null;
  ghost: GhostTileState | null;
  ghostRef: RefObject<HTMLDivElement | null>;
  editContainerRef: RefObject<HTMLDivElement | null>;
  rootRef: RefObject<HTMLDivElement | null>;
  pressHandlers: {
    onPointerDownCapture: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerMoveCapture: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerUpCapture: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerCancelCapture: (event: ReactPointerEvent<HTMLElement>) => void;
    onKeyDownCapture: (event: ReactKeyboardEvent<HTMLElement>) => void;
    onClickCapture: (event: ReactMouseEvent<HTMLElement>) => void;
    onContextMenuCapture: (event: ReactMouseEvent<HTMLElement>) => void;
  };
  /** 编辑态瓦片 pointerdown：非 × 按钮开始拖动/点击恢复 */
  handleEditPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  /** 编辑态拖动松手后的 click 抑制（避免拖动隐藏项后误触发恢复） */
  handleEditClickCapture: (event: ReactMouseEvent<HTMLDivElement>) => void;
  /** 编辑态瓦片键盘操作：方向键换位 */
  handleEditTileKeyDown: (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    type: AppearanceViewType,
  ) => void;
  toggleHidden: (type: AppearanceViewType) => void;
  enterEditing: () => void;
  exitEditing: () => void;
} {
  const [editing, setEditing] = useState(false);
  const [editOrder, setEditOrder] = useState<AppearanceViewType[]>([]);
  const [hiddenSet, setHiddenSet] = useState<Set<AppearanceViewType>>(
    () => new Set(),
  );
  const [draggingType, setDraggingType] =
    useState<AppearanceViewType | null>(null);
  const [ghost, setGhost] = useState<GhostTileState | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const editContainerRef = useRef<HTMLDivElement | null>(null);
  const ghostRef = useRef<HTMLDivElement | null>(null);

  const visibleTypesRef = useRef(visibleTypes);
  const allTypesRef = useRef(allTypes);
  const onUpdateRef = useRef(onUpdateViewLayout);
  const onTriggerLongPressRef = useRef(onTriggerLongPress);
  visibleTypesRef.current = visibleTypes;
  allTypesRef.current = allTypes;
  onUpdateRef.current = onUpdateViewLayout;
  onTriggerLongPressRef.current = onTriggerLongPress;

  const editingRef = useRef(false);
  const draftOrderRef = useRef<AppearanceViewType[]>([]);
  const hiddenSetRef = useRef<Set<AppearanceViewType>>(new Set());
  const initialOrderRef = useRef<AppearanceViewType[]>([]);
  const pressRef = useRef<PressState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const dragWindowCleanupRef = useRef<(() => void) | null>(null);
  /** 隐藏项等待超过位移阈值才真正开始拖动，保证不带位移的单击仍能恢复隐藏项 */
  const pendingHiddenDragCleanupRef = useRef<(() => void) | null>(null);
  const suppressClickRef = useRef(false);
  const suppressTimerRef = useRef<number | null>(null);
  const suppressEditClickRef = useRef(false);
  const suppressEditClickTimerRef = useRef<number | null>(null);
  /** 拖动换位前的各瓦片视觉矩形（含进行中的 FLIP 视觉位置），供 layout effect 做 FLIP */
  const flipFromRectsRef = useRef<Map<AppearanceViewType, DOMRect> | null>(
    null,
  );
  const flipAnimationsRef = useRef<Animation[]>([]);

  const cancelFlipAnimations = useCallback(() => {
    for (const animation of flipAnimationsRef.current) {
      try {
        animation.cancel();
      } catch {
        // 动画已结束
      }
    }
    flipAnimationsRef.current = [];
  }, []);

  const clearPress = useCallback(() => {
    const press = pressRef.current;
    if (press?.timer != null) {
      window.clearTimeout(press.timer);
    }
    press?.cleanup?.();
    if (press) press.cleanup = null;
    pressRef.current = null;
  }, []);

  const persistLayout = useCallback(
    (order: AppearanceViewType[], hidden: Set<AppearanceViewType>) => {
      const visible = order.filter((type) => !hidden.has(type));
      if (visible.length === 0) return;
      onUpdateRef.current?.(visible, order);
    },
    [],
  );

  const exitEditing = useCallback(() => {
    clearPress();
    pendingHiddenDragCleanupRef.current?.();
    pendingHiddenDragCleanupRef.current = null;
    cancelFlipAnimations();
    flipFromRectsRef.current = null;
    const cleanup = dragWindowCleanupRef.current;
    dragWindowCleanupRef.current = null;
    cleanup?.();
    dragRef.current = null;
    setDraggingType(null);
    setGhost(null);
    editingRef.current = false;
    setEditing(false);
    draftOrderRef.current = [];
    setEditOrder([]);
    const empty = new Set<AppearanceViewType>();
    hiddenSetRef.current = empty;
    setHiddenSet(empty);
    initialOrderRef.current = [];
  }, [cancelFlipAnimations, clearPress]);

  const enterEditing = useCallback(() => {
    const order = allTypesRef.current;
    if (order.length === 0) return;
    const visibleSet = new Set(visibleTypesRef.current);
    const hidden = new Set(order.filter((type) => !visibleSet.has(type)));
    editingRef.current = true;
    draftOrderRef.current = [...order];
    initialOrderRef.current = [...order];
    hiddenSetRef.current = hidden;
    setEditOrder([...order]);
    setHiddenSet(hidden);
    setEditing(true);
  }, []);

  const applyGhostTransform = useCallback((drag: DragState) => {
    const ghostEl = ghostRef.current;
    if (!ghostEl) return;
    const dx = drag.lastX - drag.startX;
    const dy = drag.lastY - drag.startY;
    ghostEl.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
  }, []);

  /** 记录当前 DOM 里各瓦片的屏幕矩形（getBoundingClientRect 包含进行中的动画位移） */
  const captureFlipRects = useCallback(
    (): Map<AppearanceViewType, DOMRect> | null => {
      const container = editContainerRef.current;
      if (!container) return null;
      const rects = new Map<AppearanceViewType, DOMRect>();
      for (const el of container.querySelectorAll<HTMLElement>(
        "[data-view-item]",
      )) {
        const raw = el.getAttribute("data-view-item") ?? "";
        if (!isAppearanceViewType(raw)) continue;
        rects.set(raw, el.getBoundingClientRect());
      }
      return rects.size > 0 ? rects : null;
    },
    [],
  );

  const applyDragAtRef = useRef<(clientX: number, clientY: number) => void>(
    () => undefined,
  );
  applyDragAtRef.current = (clientX: number, clientY: number) => {
    const drag = dragRef.current;
    if (!drag) return;
    drag.lastX = clientX;
    drag.lastY = clientY;
    if (!drag.moved) {
      const movedDx = clientX - drag.startX;
      const movedDy = clientY - drag.startY;
      if (Math.hypot(movedDx, movedDy) > 4) drag.moved = true;
    }
    applyGhostTransform(drag);
    const slotRects = drag.slotRects;
    if (!slotRects || slotRects.length === 0) return;
    if (slotRects.every((rect) => rect.width === 0 && rect.height === 0)) return;
    let targetIndex = -1;
    for (let i = 0; i < slotRects.length; i += 1) {
      const rect = slotRects[i];
      if (!rect) continue;
      if (
        clientX >= rect.left &&
        clientX <= rect.right &&
        clientY >= rect.top &&
        clientY <= rect.bottom
      ) {
        targetIndex = i;
        break;
      }
    }
    if (targetIndex < 0) {
      // 落在瓦片间隙里：取最近的槽位中心，拖动不会因为一点缝隙失效
      let best = Number.POSITIVE_INFINITY;
      for (let i = 0; i < slotRects.length; i += 1) {
        const rect = slotRects[i];
        if (!rect) continue;
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const dist = (clientX - cx) ** 2 + (clientY - cy) ** 2;
        if (dist < best) {
          best = dist;
          targetIndex = i;
        }
      }
    }
    const order = draftOrderRef.current;
    const from = order.indexOf(drag.type);
    if (from < 0 || targetIndex < 0 || targetIndex === from) return;
    const next = [...order];
    next.splice(from, 1);
    next.splice(Math.min(targetIndex, next.length), 0, drag.type);
    drag.moved = true;
    flipFromRectsRef.current = captureFlipRects();
    draftOrderRef.current = next;
    setEditOrder(next);
  };

  // 拖动换位后的 FLIP：每个瓦片从上一帧视觉位置平滑滑到新槽位；拖动中的占位瓦片跳过。
  useLayoutEffect(() => {
    const from = flipFromRectsRef.current;
    flipFromRectsRef.current = null;
    if (!editing || !from) return;
    cancelFlipAnimations();
    const container = editContainerRef.current;
    if (!container) return;
    const reduceMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduceMotion) return;
    const animations: Animation[] = [];
    for (const el of container.querySelectorAll<HTMLElement>(
      "[data-view-item]",
    )) {
      const raw = el.getAttribute("data-view-item") ?? "";
      if (!isAppearanceViewType(raw)) continue;
      if (el.getAttribute("data-dragging") === "true") continue;
      const oldRect = from.get(raw);
      if (!oldRect) continue;
      const newRect = el.getBoundingClientRect();
      const dx = oldRect.left - newRect.left;
      const dy = oldRect.top - newRect.top;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      if (typeof el.animate !== "function") continue;
      const animation = el.animate(
        [
          { transform: `translate3d(${dx}px, ${dy}px, 0)` },
          { transform: "translate3d(0, 0, 0)" },
        ],
        {
          duration: 220,
          easing: "cubic-bezier(0.22, 0.8, 0.24, 1)",
        },
      );
      animations.push(animation);
    }
    flipAnimationsRef.current = animations;
  }, [cancelFlipAnimations, editOrder, editing]);

  const captureSlots = useCallback((): DOMRect[] | null => {
    const container = editContainerRef.current;
    if (!container) return null;
    const els = Array.from(
      container.querySelectorAll<HTMLElement>("[data-view-item]"),
    );
    if (els.length === 0) return null;
    const rects = els.map((el) => el.getBoundingClientRect());
    // 无布局环境（测试/jsdom）全部为 0：没有可命中的几何信息，不参与重排
    if (rects.every((rect) => rect.width === 0 && rect.height === 0)) return null;
    return rects;
  }, []);

  const finishDragRef = useRef<(commit: boolean) => void>(() => undefined);
  finishDragRef.current = (commit: boolean) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    const cleanup = dragWindowCleanupRef.current;
    dragWindowCleanupRef.current = null;
    cleanup?.();
    const root = rootRef.current;
    if (root?.hasPointerCapture?.(drag.pointerId)) {
      try {
        root.releasePointerCapture(drag.pointerId);
      } catch {
        // 指针已结束
      }
    }
    setDraggingType(null);
    setGhost(null);
    if (commit && drag.moved) {
      // 松手后浏览器还会派发一次 click（命中隐藏瓦片会触发「恢复」）：吞掉这一次 click。
      suppressEditClickRef.current = true;
      if (suppressEditClickTimerRef.current !== null) {
        window.clearTimeout(suppressEditClickTimerRef.current);
      }
      suppressEditClickTimerRef.current = window.setTimeout(() => {
        suppressEditClickRef.current = false;
        suppressEditClickTimerRef.current = null;
      }, 150);
    }
    if (!commit) return;
    const order = draftOrderRef.current;
    const initial = initialOrderRef.current;
    const changed =
      order.length !== initial.length ||
      order.some((type, index) => type !== initial[index]);
    if (changed) {
      initialOrderRef.current = [...order];
      persistLayout(order, hiddenSetRef.current);
    }
  };

  const startDrag = useCallback(
    (
      pointerId: number,
      type: AppearanceViewType,
      clientX: number,
      clientY: number,
      existingRects?: DOMRect[] | null,
    ) => {
      const rects = existingRects ?? captureSlots();
      const drag: DragState = {
        pointerId,
        type,
        startX: clientX,
        startY: clientY,
        lastX: clientX,
        lastY: clientY,
        slotRects: rects,
        moved: false,
      };
      dragRef.current = drag;
      setDraggingType(type);
      if (rects) {
        const idx = draftOrderRef.current.indexOf(type);
        if (idx >= 0 && rects[idx]) {
          setGhost({ type, rect: toGhostRect(rects[idx]) });
        }
      }

      const onMove = (event: PointerEvent) => {
        const current = dragRef.current;
        if (!current || (event.pointerId ?? 0) !== current.pointerId) return;
        if (event.cancelable) event.preventDefault();
        applyDragAtRef.current(event.clientX, event.clientY);
      };
      const onEnd = (event: PointerEvent) => {
        const current = dragRef.current;
        if (!current || (event.pointerId ?? 0) !== current.pointerId) return;
        finishDragRef.current(true);
      };
      const onTouchMove = (event: TouchEvent) => {
        if (!dragRef.current) return;
        if (event.cancelable) event.preventDefault();
      };
      dragWindowCleanupRef.current?.();
      window.addEventListener("pointermove", onMove, { passive: false });
      window.addEventListener("pointerup", onEnd);
      window.addEventListener("pointercancel", onEnd);
      window.addEventListener("touchmove", onTouchMove, { passive: false });
      dragWindowCleanupRef.current = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onEnd);
        window.removeEventListener("pointercancel", onEnd);
        window.removeEventListener("touchmove", onTouchMove);
      };
    },
    [captureSlots],
  );

  // 长按后进入编辑态：等编辑容器挂载后补齐槽位快照 / 幽灵瓦片
  useLayoutEffect(() => {
    const drag = dragRef.current;
    if (!editing || !drag || drag.slotRects) return;
    const rects = captureSlots();
    if (!rects) return;
    drag.slotRects = rects;
    const idx = draftOrderRef.current.indexOf(drag.type);
    if (idx >= 0 && rects[idx]) {
      setGhost({ type: drag.type, rect: toGhostRect(rects[idx]) });
    }
    applyGhostTransform(drag);
    applyDragAtRef.current(drag.lastX, drag.lastY);
  }, [editing, draggingType, captureSlots, applyGhostTransform]);

  useLayoutEffect(() => {
    const drag = dragRef.current;
    if (!ghost || !drag) return;
    applyGhostTransform(drag);
  }, [ghost, applyGhostTransform]);

  // 卸载清理
  useEffect(
    () => () => {
      clearPress();
      pendingHiddenDragCleanupRef.current?.();
      pendingHiddenDragCleanupRef.current = null;
      dragWindowCleanupRef.current?.();
      dragWindowCleanupRef.current = null;
      if (suppressTimerRef.current !== null) {
        window.clearTimeout(suppressTimerRef.current);
      }
      if (suppressEditClickTimerRef.current !== null) {
        window.clearTimeout(suppressEditClickTimerRef.current);
      }
      cancelFlipAnimations();
    },
    [cancelFlipAnimations, clearPress],
  );

  // 外部保存失败 / 服务端数据回滚时，编辑态本地草稿跟着回到最新 props，
  // 避免继续用失败的乐观草稿提交下一次编辑。拖动中不打断。
  useEffect(() => {
    if (!editingRef.current || dragRef.current) return;
    const order = allTypes;
    const visibleSet = new Set(visibleTypes);
    const nextHidden = new Set(order.filter((type) => !visibleSet.has(type)));
    const current = draftOrderRef.current;
    const sameOrder =
      current.length === order.length &&
      current.every((type, index) => type === order[index]);
    const sameHidden =
      nextHidden.size === hiddenSetRef.current.size &&
      Array.from(nextHidden).every((type) => hiddenSetRef.current.has(type));
    if (sameOrder && sameHidden) return;
    draftOrderRef.current = [...order];
    initialOrderRef.current = [...order];
    hiddenSetRef.current = nextHidden;
    setEditOrder([...order]);
    setHiddenSet(nextHidden);
  }, [visibleTypes, allTypes, editing]);

  // 进入编辑态后把焦点移进编辑组，键盘用户/读屏不会落回 body。
  useEffect(() => {
    if (!editing) return;
    const el = editContainerRef.current;
    if (!el) return;
    try {
      el.focus({ preventScroll: true });
    } catch {
      el.focus();
    }
  }, [editing]);

  // 点空白处 / Esc 退出编辑态
  useEffect(() => {
    if (!editing) return;
    const onDocPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.("[data-view-switcher-scope]")) return;
      exitEditing();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") exitEditing();
    };
    document.addEventListener("pointerdown", onDocPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onDocPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [editing, exitEditing]);

  const handlePressPointerDownCapture = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (editingRef.current) {
        // 编辑态里下一次按下（比如点 × / +）不再吞掉它的 click
        suppressClickRef.current = false;
        return;
      }
      if (event.pointerType === "mouse" && event.button !== 0) return;
      const target = event.target as Element | null;
      if (!target || target.closest("[data-view-x]")) return;
      const trigger = target.closest('[data-testid="view-switcher-trigger"]');
      const itemEl = target.closest<HTMLElement>("[data-type]");
      let type: AppearanceViewType | null = null;
      if (itemEl) {
        const raw = itemEl.getAttribute("data-type");
        if (raw && isAppearanceViewType(raw)) type = raw;
      }
      if (!type && !trigger) return;
      if (pressRef.current) clearPress();
      const source: EditSource = type
        ? itemEl?.closest('[data-testid="view-switcher-board"]')
          ? "board"
          : "classic"
        : "trigger";
      const pointerId = event.pointerId ?? 0;
      const press: PressState = {
        pointerId,
        source,
        type,
        startX: event.clientX,
        startY: event.clientY,
        timer: null,
        cleanup: null,
      };
      // 长按倒计时期间指针可能移出切换器后才松手：必须在 window 上清理，
      // 否则 480ms 到点会在指针已抬起的情况下误进编辑态。
      const onWindowPointerEnd = (pointerEvent: PointerEvent) => {
        if ((pointerEvent.pointerId ?? 0) !== pointerId) return;
        clearPress();
      };
      const onWindowBlur = () => clearPress();
      window.addEventListener("pointerup", onWindowPointerEnd, true);
      window.addEventListener("pointercancel", onWindowPointerEnd, true);
      window.addEventListener("blur", onWindowBlur);
      press.cleanup = () => {
        window.removeEventListener("pointerup", onWindowPointerEnd, true);
        window.removeEventListener("pointercancel", onWindowPointerEnd, true);
        window.removeEventListener("blur", onWindowBlur);
      };
      press.timer = window.setTimeout(() => {
        if (pressRef.current !== press) return;
        press.cleanup?.();
        press.cleanup = null;
        pressRef.current = null;
        suppressClickRef.current = true;
        if (suppressTimerRef.current !== null) {
          window.clearTimeout(suppressTimerRef.current);
        }
        suppressTimerRef.current = window.setTimeout(() => {
          suppressClickRef.current = false;
          suppressTimerRef.current = null;
        }, 1500);
        try {
          rootRef.current?.setPointerCapture?.(pointerId);
        } catch {
          // 有些环境 / 指针已结束时不支持捕获
        }
        enterEditing();
        if (source === "trigger" || type === null) {
          onTriggerLongPressRef.current?.();
        } else {
          startDrag(pointerId, type, press.startX, press.startY);
        }
      }, VIEW_SWITCHER_LONG_PRESS_MS);
      pressRef.current = press;
    },
    [clearPress, enterEditing, startDrag],
  );

  const handlePressPointerMoveCapture = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const press = pressRef.current;
      if (!press || press.pointerId !== (event.pointerId ?? 0)) return;
      const dx = event.clientX - press.startX;
      const dy = event.clientY - press.startY;
      if (Math.hypot(dx, dy) > PRESS_MOVE_TOLERANCE_PX) clearPress();
    },
    [clearPress],
  );

  const handlePressPointerEndCapture = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const press = pressRef.current;
      if (!press || press.pointerId !== (event.pointerId ?? 0)) return;
      clearPress();
    },
    [clearPress],
  );

  const handlePressKeyDownCapture = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (editingRef.current) return;
      if (event.key !== "F2" && event.key !== "ContextMenu") return;
      const target = event.target as Element | null;
      const trigger = target?.closest('[data-testid="view-switcher-trigger"]');
      const itemEl = target?.closest<HTMLElement>("[data-type]");
      if (!trigger && !itemEl) return;
      event.preventDefault();
      event.stopPropagation();
      if (pressRef.current) clearPress();
      suppressClickRef.current = true;
      if (suppressTimerRef.current !== null) {
        window.clearTimeout(suppressTimerRef.current);
      }
      suppressTimerRef.current = window.setTimeout(() => {
        suppressClickRef.current = false;
        suppressTimerRef.current = null;
      }, 1500);
      enterEditing();
      if (trigger) onTriggerLongPressRef.current?.();
    },
    [clearPress, enterEditing],
  );

  const handleClickCapture = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (!suppressClickRef.current) return;
    const target = event.target as Element | null;
    if (target?.closest?.("[data-view-x]")) {
      suppressClickRef.current = false;
      return;
    }
    suppressClickRef.current = false;
    if (suppressTimerRef.current !== null) {
      window.clearTimeout(suppressTimerRef.current);
      suppressTimerRef.current = null;
    }
    event.preventDefault();
    event.stopPropagation();
  }, []);

  const handleContextMenuCapture = useCallback(
    (event: ReactMouseEvent<HTMLElement>) => {
      if (editingRef.current || pressRef.current) event.preventDefault();
    },
    [],
  );

  const handleEditPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!editingRef.current) return;
      suppressClickRef.current = false;
      if (suppressEditClickTimerRef.current !== null) {
        window.clearTimeout(suppressEditClickTimerRef.current);
        suppressEditClickTimerRef.current = null;
      }
      suppressEditClickRef.current = false;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      const target = event.target as Element | null;
      if (!target || target.closest("[data-view-x]")) return;
      const itemEl = target.closest<HTMLElement>("[data-view-item]");
      const raw = itemEl?.getAttribute("data-view-item") ?? "";
      if (!raw || !isAppearanceViewType(raw)) return;
      if (dragRef.current) finishDragRef.current(true);
      pendingHiddenDragCleanupRef.current?.();
      pendingHiddenDragCleanupRef.current = null;

      const hidden = hiddenSetRef.current.has(raw);
      if (hidden) {
        // 隐藏项既要支持单击恢复，又要支持拖动：按下先挂起，位移超过 4px 才真正开始拖，
        // 这样不动的单击不会把瓦片切成 invisible，浏览器仍会把 click 派发回按钮。
        const pointerId = event.pointerId ?? 0;
        const startX = event.clientX;
        const startY = event.clientY;
        const cleanup = () => {
          window.removeEventListener("pointermove", onPendingMove);
          window.removeEventListener("pointerup", onPendingEnd);
          window.removeEventListener("pointercancel", onPendingEnd);
          if (pendingHiddenDragCleanupRef.current === cleanup) {
            pendingHiddenDragCleanupRef.current = null;
          }
        };
        const onPendingMove = (moveEvent: PointerEvent) => {
          if ((moveEvent.pointerId ?? 0) !== pointerId) return;
          if (
            Math.hypot(
              moveEvent.clientX - startX,
              moveEvent.clientY - startY,
            ) <= 4
          ) {
            return;
          }
          cleanup();
          startDrag(pointerId, raw, startX, startY);
          applyDragAtRef.current(moveEvent.clientX, moveEvent.clientY);
        };
        const onPendingEnd = (endEvent: PointerEvent) => {
          if ((endEvent.pointerId ?? 0) !== pointerId) return;
          cleanup();
        };
        window.addEventListener("pointermove", onPendingMove);
        window.addEventListener("pointerup", onPendingEnd);
        window.addEventListener("pointercancel", onPendingEnd);
        pendingHiddenDragCleanupRef.current = cleanup;
        return;
      }

      event.preventDefault();
      const container = editContainerRef.current;
      let rects: DOMRect[] | null = null;
      if (container) {
        const els = Array.from(
          container.querySelectorAll<HTMLElement>("[data-view-item]"),
        );
        rects = els.map((el) => el.getBoundingClientRect());
      }
      startDrag(event.pointerId ?? 0, raw, event.clientX, event.clientY, rects);
    },
    [startDrag],
  );

  const handleEditClickCapture = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!suppressEditClickRef.current) return;
      suppressEditClickRef.current = false;
      if (suppressEditClickTimerRef.current !== null) {
        window.clearTimeout(suppressEditClickTimerRef.current);
        suppressEditClickTimerRef.current = null;
      }
      event.preventDefault();
      event.stopPropagation();
    },
    [],
  );

  const moveDraftType = useCallback(
    (type: AppearanceViewType, delta: number) => {
      if (!editingRef.current || dragRef.current) return;
      const order = draftOrderRef.current;
      const from = order.indexOf(type);
      const to = from + delta;
      if (from < 0 || to < 0 || to >= order.length) return;
      const next = [...order];
      next.splice(from, 1);
      next.splice(to, 0, type);
      draftOrderRef.current = next;
      initialOrderRef.current = [...next];
      setEditOrder(next);
      persistLayout(next, hiddenSetRef.current);
    },
    [persistLayout],
  );

  const handleEditTileKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>, type: AppearanceViewType) => {
      if (!editingRef.current) return;
      if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        moveDraftType(type, -1);
      } else if (event.key === "ArrowRight" || event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        moveDraftType(type, 1);
      }
    },
    [moveDraftType],
  );

  const toggleHidden = useCallback(
    (type: AppearanceViewType) => {
      if (!editingRef.current) return;
      const order = draftOrderRef.current;
      const hidden = hiddenSetRef.current;
      const isHidden = hidden.has(type);
      if (!isHidden) {
        const visibleCount = order.filter((item) => !hidden.has(item)).length;
        if (visibleCount <= 1) return; // 至少保留一个可见视图
      }
      const nextHidden = new Set(hidden);
      if (isHidden) nextHidden.delete(type);
      else nextHidden.add(type);
      hiddenSetRef.current = nextHidden;
      setHiddenSet(nextHidden);
      persistLayout(order, nextHidden);
    },
    [persistLayout],
  );

  return {
    editing,
    editOrder,
    hiddenSet,
    draggingType,
    ghost,
    ghostRef,
    editContainerRef,
    rootRef,
    pressHandlers: {
      onPointerDownCapture: handlePressPointerDownCapture,
      onPointerMoveCapture: handlePressPointerMoveCapture,
      onPointerUpCapture: handlePressPointerEndCapture,
      onPointerCancelCapture: handlePressPointerEndCapture,
      onKeyDownCapture: handlePressKeyDownCapture,
      onClickCapture: handleClickCapture,
      onContextMenuCapture: handleContextMenuCapture,
    },
    handleEditPointerDown,
    handleEditClickCapture,
    handleEditTileKeyDown,
    toggleHidden,
    enterEditing,
    exitEditing,
  };
}
