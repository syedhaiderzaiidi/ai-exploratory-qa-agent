# Ponto Coffee Roasters — business requirements

Written from the features the storefront shows (shop list, search, coffee page, basket,
checkout, account creation, newsletter, navigation) and ordinary e-commerce expectations.
They name no suspected defect. Frozen before any scored execution.

```text
REQ-SHOP-01: The shop lists every coffee with its name, price and picture, and each coffee can be opened from the list.
REQ-SHOP-02: Opening a coffee shows the same name, price and picture as the list, with its origin, roast level and weight, and offers a way back to the list.
REQ-SRCH-01: Searching by name, origin or flavour shows only the matching coffees, ignoring letter case, and updates as the search text changes.
REQ-SRCH-02: A search with no matching coffee shows a message saying that nothing was found, and clearing the search restores the full list.
REQ-CART-01: Adding a coffee puts exactly that coffee in the basket with quantity 1; adding it again raises its quantity by 1.
REQ-CART-02: The quantity of each basket line can be increased and decreased, and is never shown as zero or negative.
REQ-CART-03: The customer can remove a single coffee from the basket, or empty the whole basket.
REQ-CART-04: Each basket line shows the unit price and a line subtotal equal to unit price times quantity.
REQ-CART-05: The basket total equals the sum of all line subtotals and updates immediately after every change.
REQ-CART-06: The basket keeps its contents while moving between pages and after a reload.
REQ-CART-07: An empty basket says it is empty, offers a way back to the shop, and cannot be checked out.
REQ-CHK-01: Checkout requires first name, last name, email, phone, address, city and postcode.
REQ-CHK-02: Checkout refuses a badly formatted email address, phone number or postcode with a message next to the field.
REQ-CHK-03: A review step shows the delivery details entered and lets the customer go back and change them without losing them.
REQ-CHK-04: The order summary shown before placing the order has the same coffees, quantities and total as the basket.
REQ-ORD-01: Placing the order shows a confirmation with an order reference and empties the basket.
REQ-ORD-02: An order cannot be placed twice by repeated clicks, or by returning to checkout afterwards.
REQ-ACC-01: Creating an account requires a name, a valid email address and a password; missing or invalid values are refused with a message next to the field.
REQ-ACC-02: On sign-up the password is hidden while typed and has a sensible minimum strength, and success is confirmed to the customer.
REQ-NEWS-01: The newsletter form refuses an empty or malformed email address and confirms a valid subscription.
REQ-NAV-01: Header and in-page links go where their label says: the shop name and Shop lead to the shop list, Create account to sign-up, Basket to the basket.
REQ-NAV-02: A page address can be reloaded or opened directly, and an unknown address shows a not-found message.
REQ-UX-01: Every action gives visible feedback, and error messages say what is wrong and how to fix it.
REQ-UX-02: Visible text is correctly spelled, uses consistent terms and currency format, and matches what the page does.
REQ-UX-03: Information about a coffee is the same everywhere that coffee is shown.
REQ-INPUT-01: Text fields accept realistic input, including long and accented names, without cutting it off or breaking the page.
REQ-A11Y-01: Every interactive control can be reached and used with the keyboard alone, with a visible focus indicator.
REQ-A11Y-02: Fields, buttons and links have descriptive accessible names, images have suitable alternative text, and errors are announced to assistive technology.
REQ-A11Y-03: Text has enough contrast to be read comfortably.
REQ-RESP-01: On a 375 pixel wide mobile viewport every page fits without horizontal scrolling and all controls stay visible and usable.
REQ-HLTH-01: Browsing and buying produce no browser console errors and no failed network requests.
```
