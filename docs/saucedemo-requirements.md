# SauceDemo (external target) business requirements

Written from what a shopper and a store owner would reasonably expect. They contain
no knowledge of defects, expected results per page or suggested test steps.

```text
REQ-SD-AUTH-01: A user who enters valid credentials is logged in and sees the products page.
REQ-SD-AUTH-02: Invalid or missing credentials are rejected with an error message.
REQ-SD-AUTH-03: After logging out, the products page cannot be opened without logging in again.
REQ-SD-INV-01: The products page lists every product with a name, a price and a way to add it to the cart.
REQ-SD-INV-02: Opening a product shows its details with the same name and price as in the product list.
REQ-SD-SORT-01: Sorting by name (A to Z, Z to A) and by price (low to high, high to low) orders the product list accordingly.
REQ-SD-CART-01: A shopper can add products to the cart and remove them; removed products no longer appear in the cart.
REQ-SD-CART-02: The cart keeps its contents while the shopper moves around the site.
REQ-SD-CHK-01: Checkout requires a first name, a last name and a postal code; missing information is rejected.
REQ-SD-CHK-02: The order summary's item total equals the sum of the product prices, and the total equals item total plus tax.
REQ-SD-CHK-03: Finishing the order shows an order confirmation.
REQ-SD-UI-01: Pages load without browser console errors.
REQ-SD-RESP-01: The store remains usable on a 375 pixel wide mobile screen without horizontal scrolling.
```
