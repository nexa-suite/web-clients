/** Legacy catalog assets are either served by this application or absent. */
export function catalogAssetPath(
  path: string | null | undefined,
): string | null {
  return path &&
    !path.includes("..") &&
    /^\/catalog-items\/[a-z\d][a-z\d._-]*\.(?:avif|gif|jpe?g|png|webp)$/i.test(
      path,
    )
    ? path
    : null;
}

export function catalogStatus(status: string): string {
  switch (status) {
    case "ACTIVE":
      return "Active";
    case "DRAFT":
      return "Draft";
    case "INACTIVE":
      return "Inactive";
    case "DISCONTINUED":
      return "Discontinued";
    case "ARCHIVED":
      return "Archived";
    default:
      return "Status unavailable";
  }
}

export function catalogStorage(storage: string | null): string | null {
  switch (storage) {
    case "AMBIENT":
      return "Ambient";
    case "REFRIGERATED":
      return "Refrigerated";
    case "FROZEN":
      return "Frozen";
    default:
      return null;
  }
}
