import type { Category, BaseQueryParams } from "../../types";

/**
 * @deprecated The Storefront API has no category list route; group products
 * with collections instead. Removed in a later release.
 */
export interface CategoryQueryParams extends BaseQueryParams {
  name?: string;
  is_active?: boolean;
  parent_id?: number | null;
}

export type { Category };
