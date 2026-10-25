/** i18n strings for the ER redesign. Add keys here, not in mapping.ts. */
export const erEn = {
  erTableNameExists: "A table named \"{name}\" already exists.",
  erTableNameRequired: "Enter a table name first.",
  erCreateTableBtn: "Create table",
  erColumnTypeLabel: "Column type",
  erPrimaryKeyLabel: "Primary key",
  erForeignKeyTitle: "Foreign Key",
  erUniqueIndexTitle: "Unique Index",
  erNotNullTitle: "NOT NULL",
  erNullableLabel: "Nullable",
  erNavigatorTitle: "Tables",
  erStatusLine: "{tables} tables, {relations} relations",
  feUpToDateTitle: "Up to date",
  feCopyFailed: "Could not copy to the clipboard.",
  feConfirmTitle: "Apply migration to database",
} as const;

export const erVi = {
  erTableNameExists: "Đã có bảng tên \"{name}\".",
  erTableNameRequired: "Hãy nhập tên bảng trước.",
  erCreateTableBtn: "Tạo bảng",
  erColumnTypeLabel: "Kiểu dữ liệu cột",
  erPrimaryKeyLabel: "Khoá chính",
  erForeignKeyTitle: "Khoá ngoại",
  erUniqueIndexTitle: "Chỉ mục duy nhất",
  erNotNullTitle: "NOT NULL",
  erNullableLabel: "Cho phép NULL",
  erNavigatorTitle: "Danh sách bảng",
  erStatusLine: "{tables} bảng, {relations} quan hệ",
  feUpToDateTitle: "Đã đồng bộ",
  feCopyFailed: "Không thể sao chép vào clipboard.",
  feConfirmTitle: "Áp dụng migration vào cơ sở dữ liệu",
} as const;
