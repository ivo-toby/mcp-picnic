import { describe, expect, it, vi } from "vitest"
import { toolRegistry } from "../../../src/tools/registry.js"
import "../../../src/tools/picnic-tools.js"

const getDelivery = vi.hoisted(() => vi.fn())
vi.mock("../../../src/utils/picnic-client.js", () => ({
  getPicnicClient: () => ({ delivery: { getDelivery } }),
}))

async function page(args: { offset?: number; limit?: number } = {}) {
  const result = await toolRegistry.executeTool("picnic_get_delivery", { deliveryId: "d", ...args })
  return JSON.parse(result.content[0].text!)
}

describe("delivery pagination", () => {
  it("continues across orders without skipping or repeating lines", async () => {
    const items = Array.from({ length: 51 }, (_, i) => ({ display_price: i + 1, items: [] }))
    const orders = [
      { id: "a", items: items.slice(0, 49) },
      { id: "b", items: items.slice(49) },
    ]
    getDelivery.mockResolvedValue({ orders })
    const first = await page()
    expect(first.pagination).toEqual({
      offset: 0,
      limit: 50,
      returned: 50,
      total: 51,
      hasMore: true,
      nextOffset: 50,
    })
    const last = await page({ offset: first.pagination.nextOffset })
    expect(last.summary).toBeUndefined()
    expect([...first.lines, ...last.lines]).toEqual(
      items.map(({ display_price: price }) => ({
        orderId: price <= 49 ? "a" : "b",
        price,
        items: [],
      })),
    )
    expect(last.pagination).toMatchObject({ hasMore: false, nextOffset: null })
    expect((await page({ offset: 51 })).lines).toEqual([])
    expect((await page({ limit: 1 })).pagination.nextOffset).toBe(1)
  })

  it("summarizes order totals, returns and affected articles without payment details", async () => {
    const totals = {
      total_price: 450,
      checkout_total_price: 550,
      total_deposit: 100,
      total_savings: 50,
      membership_savings: 10,
    }
    const issue = { article_id: "sku", quantity: 1, price: 250 }
    getDelivery.mockResolvedValue({
      orders: [{ id: "a", ...totals, transaction_info: { payment_type: "card" }, items: [] }],
      returned_containers: [{ type: "BAG", quantity: 2, price: 80, localized_name: "Bag" }],
      decorators: [
        {
          type: "ARTICLE_DELIVERY_ISSUES",
          issues: [{ ...issue, reason: { type: "MISSING" }, resolution: { type: "REFUND" } }],
        },
      ],
    })
    expect((await page()).summary).toEqual({
      orders: [{ orderId: "a", ...totals }],
      returned_containers: [{ type: "BAG", quantity: 2, price: 80 }],
      issues: [{ ...issue, reason: "MISSING", resolution: "REFUND" }],
    })
  })

  it("keeps quantities and discounts without treating promo text as a price", async () => {
    const article = {
      id: "sku",
      name: "Käse",
      unit_quantity: "100g",
      price: 432199,
      decorators: [{ type: "QUANTITY", quantity: 2 }],
    }
    const promo = { type: "PROMO", text: "10% Rabatt" }
    const items = [
      {
        display_price: 329,
        decorators: [promo, { type: "PRICE", display_price: 296 }],
        items: [article],
      },
      { display_price: 299, decorators: [{ type: "PRICE", display_price: 0 }], items: [] },
      { display_price: 2598, decorators: [{ type: "PROMO", text: "jetzt 12.99€" }], items: [] },
    ]
    getDelivery.mockResolvedValue({ orders: [{ id: "a", items }] })
    expect((await page()).lines).toEqual([
      {
        orderId: "a",
        price: 296,
        original_price: 329,
        savings: 33,
        promo: "10% Rabatt",
        items: [{ id: "sku", name: "Käse", unit_quantity: "100g", quantity: 2 }],
      },
      { orderId: "a", price: 0, original_price: 299, savings: 299, items: [] },
      { orderId: "a", price: 2598, promo: "jetzt 12.99€", items: [] },
    ])
  })

  it("defaults to one unit without article decorators", async () => {
    getDelivery.mockResolvedValue({ orders: [{ id: "a", items: [{ items: [{ id: "sku" }] }] }] })
    expect((await page()).lines[0].items).toEqual([{ id: "sku", quantity: 1 }])
  })

  it("reports an oversized summary even without lines", async () => {
    getDelivery.mockResolvedValue({ orders: [{ id: "a".repeat(12000), items: [] }] })
    await expect(page()).rejects.toThrow("Delivery summary exceeds the page size")
  })

  it("counts UTF-8 bytes and never skips an oversized line", async () => {
    const article = { name: "ä".repeat(3000), decorators: [] }
    const line = { items: [article] }
    const items = [line, line, { items: [article, article] }]
    getDelivery.mockResolvedValue({ orders: [{ id: "a", items }] })
    expect((await page()).pagination.nextOffset).toBe(1)
    await expect(page({ offset: 2 })).rejects.toThrow(/exceeds the page size/)
  })

  it.each([{ limit: 0 }, { limit: 51 }, { offset: -1 }, { offset: 1.5 }])(
    "rejects %j",
    async (args) => {
      await expect(page(args)).rejects.toThrow(/Invalid input/)
    },
  )
})
