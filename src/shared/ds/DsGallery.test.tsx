import { render, screen } from "@testing-library/react";
import { DsGallery } from "./DsGallery";

describe("ds gallery smoke test", () => {
  it("renders every component group without throwing", () => {
    render(<DsGallery />);

    for (const name of ["Buttons", "Fields", "Choices", "Badges", "Feedback", "Alerts", "Surfaces", "Navigation", "Layout", "Dialogs"]) {
      expect(screen.getByRole("region", { name })).toBeInTheDocument();
    }
  });

  it("gives every button an accessible name", () => {
    render(<DsGallery />);

    const unnamed = screen.getAllByRole("button").filter((b) => !b.textContent?.trim() && !b.getAttribute("aria-label") && !b.getAttribute("aria-labelledby"));

    expect(unnamed).toHaveLength(0);
  });

  it("renders dialogs with a dialog role", () => {
    render(<DsGallery />);

    expect(screen.getAllByRole("dialog").length).toBeGreaterThan(0);
  });
});
