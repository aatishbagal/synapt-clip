/** Test build details from `get_build_label`. Mirrors `build_info::BuildLabel`. */
export interface BuildLabel {
  /** Test build name such as "0.7.0-beta.1", or null for a regular build. */
  label: string | null;
  /** Short hash of the commit the build was made from. */
  commit: string | null;
  /** True when the working tree had uncommitted changes at build time. */
  dirty: boolean;
}
