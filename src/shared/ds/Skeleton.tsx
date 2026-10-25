export interface SkeletonProps {
  width?: number | string;
  height?: number | string;
  radius?: number | string;
}

export function Skeleton({ width, height, radius }: SkeletonProps) {
  return (
    <div
      className="ed-skeleton"
      style={{ width: width || "100%", height: height || 12, borderRadius: radius }}
    />
  );
}
