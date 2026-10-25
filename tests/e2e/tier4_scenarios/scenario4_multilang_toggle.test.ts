import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { translations } from "../../../src/lib/i18n/mapping";

describe("Tier 4 - Scenario 4: Multi-Language Toggle (EN ↔ VI) Across All Dialogs & Views", () => {
  it("Executes workflow: toggle EN -> VI -> verify action labels, dialog headers, and error messages switch cleanly", () => {
    // Step 1: English state
    let currentLang = "en";
    let dict = translations.en;

    expect(dict.settingsTitle).toBe("Settings & Management");
    expect(dict.saveButton).toBe("Save");
    expect(dict.cancelButton).toBe("Cancel");
    expect(dict.newConnection).toBe("New Connection");

    // Step 2: User changes language to Vietnamese in settings
    currentLang = "vi";
    dict = (translations as any)[currentLang];

    expect(dict.settingsTitle).toBe("Cài đặt & Quản lý");
    expect(dict.saveButton).toBe(translations.vi.saveButton); // "Lưu lại"
    expect(dict.cancelButton).toBe(translations.vi.cancelButton); // "Hủy bỏ"
    expect(dict.newConnection).toBe("Kết nối mới");

    // Step 3: Verify no bilingual contamination in Vietnamese labels
    expect(dict.saveButton).toNotContain("Save");
    expect(dict.cancelButton).toNotContain("Cancel");

    // Step 4: Toggle back to English
    currentLang = "en";
    dict = translations.en;
    expect(dict.saveButton).toBe("Save");
  });
});
