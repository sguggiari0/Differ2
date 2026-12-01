// Order processing module
const TAX_RATE = 0.08;

function calculateTotal(items, discount) {
  let subtotal = 0;
  for (const item of items) {
    subtotal += item.price * item.quantity;
  }
  const tax = subtotal * TAX_RATE;
  return subtotal + tax - discount;
}

function formatCurrency(amount) {
  return "$" + amount.toFixed(2);
}

class Order {
  constructor(id, customer) {
    this.id = id;
    this.customer = customer;
    this.items = [];
    this.status = "pending";
  }

  addItem(item) {
    this.items.push(item);
  }

  getTotal() {
    return calculateTotal(this.items, 0);
  }
}

module.exports = { Order, calculateTotal, formatCurrency };
