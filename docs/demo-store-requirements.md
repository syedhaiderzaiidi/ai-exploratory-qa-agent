# Demo Shop — business requirements

This document describes the **expected business behavior** of the local Demo Shop.
It is the only description of the store that the exploratory agent receives.
It is written independently of the implementation and says nothing about where
defects might be.

Requirement IDs are stable. Benchmarks, findings and coverage refer to them.

```text
REQ-AUTH-01: A registered user who enters a valid username and password is logged in and sees the product catalog.
REQ-AUTH-02: Invalid credentials are rejected with an error message and the user stays on the login page.
REQ-SEARCH-01: Searching the catalog shows exactly the products whose name contains the search text, ignoring letter case.
REQ-SEARCH-02: A search with no matching products shows a "No products found" message.
REQ-CART-01: Each cart line subtotal equals the unit price multiplied by the quantity.
REQ-CART-02: The cart total equals the sum of all line subtotals.
REQ-CART-03: Cart quantities must be whole numbers from 1 to 10. Any other quantity is rejected with an error message.
REQ-CHK-01: Checkout requires full name, email, address and postal code. Submitting with a missing field shows an error and does not place the order.
REQ-CHK-02: Checkout rejects an email address that is not in a valid format.
REQ-CHK-03: A successful checkout shows an order confirmation whose order total equals the cart total.
REQ-UI-01: Core shopping pages load without browser console errors or failed network requests.
REQ-RESP-01: Pages remain usable on a 375 pixel wide mobile viewport without horizontal scrolling.
```

Test account for the local store only: username `shopper`, password `demo-pass-123`.
These are fixture values for a loopback-only demo and grant access to nothing else.
