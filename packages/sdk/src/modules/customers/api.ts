import type { IHttpClient, ApiResponse } from "../../core/types";
import { unwrap } from "../../core/response";
import type { MetafieldWrite, StorefrontMetafields } from "../../types/metafields";
import type { ShopperCustomer, UpsertCustomerForAuthPayload } from "./types";

/**
 * The signed-in customer's profile record, reached through `sdk.customers`.
 */
export class CustomersApi {
  constructor(private http: IHttpClient) {}

  /**
   * Creates the signed-in shopper's customer record in the store, or returns
   * the one that already exists. The record uses the email of the signed-in
   * identity; an email in `payload` is ignored. Anonymous sessions and
   * identities without an email get a 403.
   *
   * @param storeRef - the store's ref or handle
   * @param payload - the shopper's name and contact fields
   * @returns The shopper's record, as the raw {@link ApiResponse}; it does not throw, so check `success`
   */
  async upsertForAuth(
    storeRef: string,
    payload: UpsertCustomerForAuthPayload
  ): Promise<ApiResponse<ShopperCustomer>> {
    return this.http.post<ShopperCustomer>(
      `/storefront/stores/${storeRef}/customers/auth/upsert`,
      payload
    );
  }

  /** The signed-in customer's metafields with customer access (spec §6.6). */
  async getMetafields(storeRef: string): Promise<StorefrontMetafields> {
    const res = await this.http.get<StorefrontMetafields>(
      `/storefront/stores/${storeRef}/customers/metafields`
    );
    return unwrap(res);
  }

  /**
   * Writes read_write metafields; `value: null` clears one. Throws
   * METAFIELD_VALUE_INVALID (details.errors[] by path) or METAFIELD_NOT_WRITABLE.
   */
  async updateMetafields(
    storeRef: string,
    values: MetafieldWrite[]
  ): Promise<StorefrontMetafields> {
    const res = await this.http.put<StorefrontMetafields>(
      `/storefront/stores/${storeRef}/customers/metafields`,
      { values }
    );
    return unwrap(res);
  }
}
