import { useTranslation } from "../../hooks/useTranslation";

export interface SpinnerProps {
  size?: number;
  label?: string;
  color?: string;
}

export function Spinner({ size = 14, label, color }: SpinnerProps) {
  const { t } = useTranslation();
  return (
    <span
      className="ed-spinner"
      role="status"
      aria-label={label ?? t("dsSpinnerLoading")}
      style={{ width: size, height: size, display: "inline-block", color }}
    />
  );
}
