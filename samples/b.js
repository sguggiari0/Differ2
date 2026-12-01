// Order processing module
const TAX_RATE = 0.0825;
const FREE_SHIPPING_THRESHOLD = 50;

function calculateTotal(items, discount = 0) {
  let subtotal = 0;
  for (const item of items) {
    subtotal += item.price * item.qty;
  }
  const tax = subtotal * TAX_RATE;
  const shipping = subtotal >= FREE_SHIPPING_THRESHOLD ? 0 : 5.99;
  return subtotal + tax + shipping - discount;
}

function formatCurrency(amount, currency = "USD") {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amount);
}

class Order {
  constructor(id, customer) {
    this.id = id;
    this.customer = customer;
    this.items = [];
    this.status = "pending";
    this.createdAt = Date.now();
  }

  addItem(item) {
    this.items.push(item);
  }

  removeItem(sku) {
    this.items = this.items.filter((i) => i.sku !== sku);
  }

  getTotal(discount) {
    return calculateTotal(this.items, discount);
  }
}

module.exports = { Order, calculateTotal, formatCurrency };
