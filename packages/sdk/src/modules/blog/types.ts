import type {
  BlogSettings,
  BlogPost as BaseBlogPost,
  BlogCategory,
  BlogTag,
  BlogPostStatus,
  BaseQueryParams,
  WithMetafields,
} from "../../types";

export interface SeoMetadata {
  meta_title: string | null;
  meta_description: string | null;
}

export interface WithSeoMetadata {
  seo_metadata?: SeoMetadata | null;
}

export type BlogPost = BaseBlogPost &
  WithSeoMetadata &
  WithMetafields & {
    product_ids?: number[];
  };

export interface BlogPostQueryParams extends BaseQueryParams {
  slug?: string;
  category_id?: number;
  category_slug?: string;
  tag_id?: number;
  tag_slug?: string;
  is_featured?: boolean;
  include_categories?: boolean;
  include_tags?: boolean;
  include_author?: boolean;
}

/** Paging and order for a post's comments. */
export interface BlogPostCommentsQuery {
  /** At most 100 (the default); a larger value is lowered to 100. */
  limit?: number;
  /** Comments to skip. Defaults to 0. */
  offset?: number;
  /** `asc` (oldest first, the default) or `desc` (newest first). */
  sort_order?: "asc" | "desc";
}

/** One page of a post's comments, with the total across all pages. */
export interface BlogPostCommentsPage {
  items: any[];
  /** Every comment the caller can see on the post, across all pages; `null` when the HTTP client does not pass response headers on. */
  total: number | null;
}

export interface BlogCategoryQueryParams extends BaseQueryParams {
  include_post_counts?: boolean;
}

export interface BlogTagQueryParams extends BaseQueryParams {
  include_post_counts?: boolean;
}

export type { BlogSettings, BlogCategory, BlogTag, BlogPostStatus };
