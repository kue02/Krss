import { describe, it, expect, beforeEach } from "vitest";
import {
  applyComponentRadiusToDocument,
  applyUISettingsPackageFromServer,
  getUISettings,
  resetUISettingsToDefaults,
  normalizeRadiusPreset,
  RADIUS_PRESET_MAP,
  type RadiusPreset,
} from "./useUISettings";

/**
 * 第五批 J 项（形状 · 圆角三合一）：
 * ① 四档预设同时落三套变量（组件 `--radius` / 表单 `--field-radius` ×1.5 / 订阅图标 `--ui-icon-radius`），
 *    默认档也显式写 8/12/8px，并带 `data-component-radius` / `data-icon-radius` 两个属性；
 * ② 单一持久化键 `componentRadius`；旧 `fieldRadius` / `iconRadius` 键安全丢弃；
 * ③ 老键 `buttonRadius` 与旧档位（xl / full / none / xs / sm / lg 等）按新四档归一。
 */
describe("圆角四档映射与单一 apply", () => {
  beforeEach(() => {
    const root = document.documentElement;
    root.removeAttribute("data-component-radius");
    root.removeAttribute("data-icon-radius");
    root.style.removeProperty("--radius");
    root.style.removeProperty("--field-radius");
    root.style.removeProperty("--ui-icon-radius");
  });

  it("映射表四档：组件 8/12/16/9999，表单 ×1.5，图标跟随组件", () => {
    expect(RADIUS_PRESET_MAP.default).toEqual({
      component: "8px",
      field: "12px",
      icon: "8px",
    });
    expect(RADIUS_PRESET_MAP.soft).toEqual({
      component: "12px",
      field: "18px",
      icon: "12px",
    });
    expect(RADIUS_PRESET_MAP.large).toEqual({
      component: "16px",
      field: "24px",
      icon: "16px",
    });
    expect(RADIUS_PRESET_MAP.full).toEqual({
      component: "9999px",
      field: "9999px",
      icon: "9999px",
    });
  });

  it("单一 apply：四档都写三个变量 + 两个 data 属性；默认档也写 8/12/8", () => {
    const root = document.documentElement;
    const cases: Array<[RadiusPreset, string, string, string]> = [
      ["default", "8px", "12px", "8px"],
      ["soft", "12px", "18px", "12px"],
      ["large", "16px", "24px", "16px"],
      ["full", "9999px", "9999px", "9999px"],
    ];
    for (const [preset, component, field, icon] of cases) {
      applyComponentRadiusToDocument(preset);
      expect(root.style.getPropertyValue("--radius")).toBe(component);
      expect(root.style.getPropertyValue("--field-radius")).toBe(field);
      expect(root.style.getPropertyValue("--ui-icon-radius")).toBe(icon);
      expect(root.getAttribute("data-component-radius")).toBe(preset);
      expect(root.getAttribute("data-icon-radius")).toBe(preset);
    }
  });

  it("归一函数：xl→soft、full→full、soft/large 保留；其余旧档位与未知值→default", () => {
    expect(normalizeRadiusPreset("xl")).toBe("soft");
    expect(normalizeRadiusPreset("full")).toBe("full");
    expect(normalizeRadiusPreset("soft")).toBe("soft");
    expect(normalizeRadiusPreset("large")).toBe("large");
    for (const legacy of ["none", "xs", "sm", "lg", "default", "md", ""]) {
      expect(normalizeRadiusPreset(legacy)).toBe("default");
    }
    expect(normalizeRadiusPreset(undefined)).toBe("default");
    expect(normalizeRadiusPreset(12)).toBe("default");
  });
});

describe("圆角旧值迁移与兼容", () => {
  it("老键 buttonRadius 搬运后归一：xl→soft、full→full、旧档位/未知值→default", () => {
    applyUISettingsPackageFromServer({
      shared: { buttonRadius: "xl" },
      device: { desktop: {}, mobile: {} },
    });
    expect(getUISettings().componentRadius).toBe("soft");

    applyUISettingsPackageFromServer({
      shared: { buttonRadius: "full" },
      device: { desktop: {}, mobile: {} },
    });
    expect(getUISettings().componentRadius).toBe("full");

    for (const legacy of ["none", "xs", "sm", "lg", "md", "weird"]) {
      applyUISettingsPackageFromServer({
        shared: { buttonRadius: legacy },
        device: { desktop: {}, mobile: {} },
      });
      expect(getUISettings().componentRadius).toBe("default");
    }
  });

  it("旧的已保存 componentRadius 同样归一：xl→soft、full→full、none/xs/sm/lg→default、未知→default", () => {
    applyUISettingsPackageFromServer({
      shared: { componentRadius: "xl" },
      device: { desktop: {}, mobile: {} },
    });
    expect(getUISettings().componentRadius).toBe("soft");

    applyUISettingsPackageFromServer({
      shared: { componentRadius: "full" },
      device: { desktop: {}, mobile: {} },
    });
    expect(getUISettings().componentRadius).toBe("full");

    for (const legacy of ["none", "xs", "sm", "lg", "md"]) {
      applyUISettingsPackageFromServer({
        shared: { componentRadius: legacy },
        device: { desktop: {}, mobile: {} },
      });
      expect(getUISettings().componentRadius).toBe("default");
    }

    applyUISettingsPackageFromServer({
      shared: { componentRadius: "large" },
      device: { desktop: {}, mobile: {} },
    });
    expect(getUISettings().componentRadius).toBe("large");
  });

  it("旧的 fieldRadius / iconRadius 键安全丢弃，不污染新键、不报错", () => {
    applyUISettingsPackageFromServer({
      shared: { fieldRadius: "soft", iconRadius: "large" },
      device: { desktop: {}, mobile: {} },
    });
    const settings = getUISettings();
    expect("fieldRadius" in settings).toBe(false);
    expect("iconRadius" in settings).toBe(false);
    expect(settings.componentRadius).toBe("default");
  });

  it("恢复默认后 componentRadius 回到 default，四个变量由 apply 按 8/12/8 写入", () => {
    applyUISettingsPackageFromServer({
      shared: { componentRadius: "large" },
      device: { desktop: {}, mobile: {} },
    });
    expect(getUISettings().componentRadius).toBe("large");

    resetUISettingsToDefaults();
    expect(getUISettings().componentRadius).toBe("default");

    applyComponentRadiusToDocument(getUISettings().componentRadius);
    const root = document.documentElement;
    expect(root.style.getPropertyValue("--radius")).toBe("8px");
    expect(root.style.getPropertyValue("--field-radius")).toBe("12px");
    expect(root.style.getPropertyValue("--ui-icon-radius")).toBe("8px");
    expect(root.getAttribute("data-component-radius")).toBe("default");
    expect(root.getAttribute("data-icon-radius")).toBe("default");
  });
});
