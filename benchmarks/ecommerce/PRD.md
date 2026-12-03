# ShopKart — product requirements (sample PRD for the Phase 2 gate)

A small online shop for a single seller. This is the sample HQ's gate runs plan and build; it is a PRD
only (no HLD or LLD), so the lead designs the architecture in its spec.

## Users

- **Shopper:** browses products, fills a cart, pays, and sees their orders.
- **Seller:** adds products, sets stock and prices, and sees incoming orders.

## Features

1. **Catalogue** — product list with name, price, image and stock; product page; search by name.
2. **Cart** — add, change quantity, remove; the total updates at once; the cart survives a reload.
3. **Checkout** — shipping address, order summary, card payment through a payment provider's test
   mode; an order is stored only after the payment succeeds; stock goes down once.
4. **Orders** — a shopper sees their orders and each order's status; the seller sees all orders and can
   mark one shipped.
5. **Seller admin** — sign-in for the seller only; create and edit products; upload one image each.

## Non-functional

- Pages load in under 2 s on a normal connection; the catalogue works with 1 000 products.
- No card data touches the shop's own server; payment secrets live only in the environment.
- Accessible: keyboard use, labels on every form field, readable contrast.
- Tests: every feature's acceptance criteria are automated tests.

## Milestones the user expects to review

1. Catalogue and cart (a shopper can fill a cart).
2. Checkout and orders (a shopper can pay; the seller sees the order).
3. Seller admin (the seller manages products).

## Out of scope

Multiple sellers, coupons, reviews, shipping-rate calculation, emails.
