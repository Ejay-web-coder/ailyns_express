import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CartItem,
  FALLBACK_IMAGE,
  Icon,
  Logo,
  Notify,
  Page,
  Product,
  SearchBar,
  Spinner,
  categories,
  imgFallback,
  money,
} from "../shared";
import {
  CheckedVoucher,
  CheckoutDetails,
  cancelOrder,
  checkVoucher,
  fetchActiveSuggestionTexts,
  fetchOrder,
  fetchOrders,
  fetchProducts,
  fetchProfile,
  fetchVouchers,
  logChat,
  askAilynAI,
  type AiChatTurn,
  type DropOff,
  placeOrder,
  signOut,
  updateMyProfile,
  useRealtime,
} from "../lib/api";
import { errorMessage } from "../lib/supabase";
import {
  Order,
  Profile,
  Voucher,
  activeStatuses,
  formatDateTime,
  formatTime,
  initials,
  itemsSummary,
  statusLabel,
  trackingStages,
} from "../lib/types";
import { OrderDetailsModal, OrderItemsList, OrderMap } from "../components/OrderDetails";
import { DeliveryProofView } from "../components/DeliveryProof";
import { GcashPayCard, PaymentOptions, PaymentTag } from "../components/GcashPayment";
import { ProductReviews, RateOrderCard, ReviewModal, RiderRatingTag } from "../components/Reviews";
import { canReview, countLabel } from "../lib/reviews";
import { paymentLabel, paymentState } from "../lib/gcash";
import { LocationPicker } from "../components/Maps";
import { Notice, NotificationBell } from "../components/NotificationBell";
import { LatLng, geocodeOrderAddress, toLatLng, useGeocodedAddress, useStoreSettings } from "../lib/geo";
import { OUTSIDE_MAMBURAO, inMamburao } from "../lib/serviceArea";
import {
  BARANGAYS,
  DELIVERY_CITY,
  DELIVERY_PROVINCE,
  DeliveryAddress,
  MUNICIPALITIES,
  barangayOf,
  mamburaoAddress,
  municipalityError,
  splitAddress,
} from "../lib/address";
import { describeFeeRule, feeRule, formatKm, hasFeeRule, useDeliveryQuote } from "../lib/fees";
import {
  WELCOME_DISCOUNT,
  describeDiscount,
  manilaToday,
  normalizeCode,
  validCode,
  voucherDiscount,
  voucherFinePrint,
} from "../lib/vouchers";

const priceRanges = [
  { id: "any", label: "Any price", min: 0, max: Infinity },
  { id: "under100", label: "Under ₱100", min: 0, max: 100 },
  { id: "100to200", label: "₱100 – ₱200", min: 100, max: 200 },
  { id: "over200", label: "₱200 and up", min: 200, max: Infinity },
] as const;

type SavedAddress = DeliveryAddress;

/** "Poblacion 2, Mamburao" for the header and product pages, or just the town before a barangay is picked. */
const deliverToLabel = (a: SavedAddress) => {
  const barangay = barangayOf(a.address);
  return barangay ? `${barangay}, ${DELIVERY_CITY}` : DELIVERY_CITY;
};

/**
 * The delivery address fields: the municipality (starts on Mamburao, the only place Ailyn's
 * delivers; any other choice is refused when the form is sent, see `municipalityError`), a barangay
 * (required) and the street (optional). Orders always use the DELIVERY_CITY / DELIVERY_PROVINCE
 * constants.
 */
function AddressFields({ address, onChange }: { address: string; onChange?: () => void }) {
  const { street, barangay } = splitAddress(address);
  const [municipality, setMunicipality] = useState<string>(DELIVERY_CITY);
  const outside = municipalityError(municipality);
  return (
    <>
      <label>
        Municipality
        <select
          name="municipality"
          value={municipality}
          onChange={(e) => setMunicipality(e.target.value)}
          aria-invalid={outside ? true : undefined}
          aria-describedby={outside ? "municipality-warning" : undefined}
        >
          {MUNICIPALITIES.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
        {outside && (
          <small className="field-warning" id="municipality-warning" role="alert">
            {outside}
          </small>
        )}
      </label>
      <label>
        Barangay
        <select name="barangay" defaultValue={barangay} required onChange={onChange}>
          <option value="" disabled>
            Choose your barangay
          </option>
          {BARANGAYS.map((b) => (
            <option key={b} value={b}>
              {b}
            </option>
          ))}
        </select>
      </label>
      <label className="full-field">
        <span>
          Street and house number <small className="optional-tag">(optional)</small>
        </span>
        <input
          name="street"
          defaultValue={street}
          autoComplete="street-address"
          placeholder="e.g. 23 Rizal Street"
          onBlur={onChange}
        />
      </label>
    </>
  );
}

/** Reads the barangay and street fields of a form into a Mamburao address. */
const addressFromForm = (data: FormData) =>
  mamburaoAddress(String(data.get("street") ?? ""), String(data.get("barangay") ?? ""));

const readJson = <T,>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};
const writeJson = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable */
  }
};

// ------------------------------------------------------------------ app

export function CustomerApp({
  profile,
  setProfile,
  notify,
}: {
  profile: Profile;
  setProfile: (p: Profile) => void;
  notify: Notify;
}) {
  const cartKey = `ae_cart_${profile.id}`;
  const addressKey = `ae_address_${profile.id}`;
  const [page, setPage] = useState<Page>("home");
  const [products, setProducts] = useState<Product[]>([]);
  const [productsLoading, setProductsLoading] = useState(true);
  const [selected, setSelected] = useState<Product | null>(null);
  const [cart, setCart] = useState<CartItem[]>(() => readJson(cartKey, []));
  const [orders, setOrders] = useState<Order[]>([]);
  const [trackingId, setTrackingId] = useState<string | null>(null);
  const [lastOrder, setLastOrder] = useState<Order | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [activeCategory, setActiveCategory] = useState("All");
  // Vouchers running today (RLS hides coupons and other days). null: vouchers aren't set up yet.
  const [vouchers, setVouchers] = useState<Voucher[] | null>(null);
  // The saved address lives on the profile (all devices); localStorage is only a fallback.
  const [address, setAddress] = useState<SavedAddress>(() => {
    const saved = profile.address
      ? { address: profile.address, city: profile.city ?? "", province: profile.province ?? "" }
      : readJson<SavedAddress | null>(addressKey, null);
    // An address saved outside Mamburao (from before delivery was limited to it) is dropped.
    if (!saved?.address || (saved.city.trim() && saved.city.trim().toLowerCase() !== DELIVERY_CITY.toLowerCase())) {
      return mamburaoAddress("", "");
    }
    return { ...saved, city: DELIVERY_CITY, province: DELIVERY_PROVINCE };
  });

  const loadProducts = useCallback(() => {
    fetchProducts()
      .then((list) => {
        setProducts(list);
        // Keep cart prices and stock in line with the live catalog.
        setCart((current) =>
          current
            .map((item) => {
              const fresh = list.find((p) => p.id === item.id && p.active !== false);
              return fresh ? { ...fresh, quantity: Math.min(item.quantity, fresh.stock) } : null;
            })
            .filter((item): item is CartItem => !!item && item.quantity > 0),
        );
      })
      .catch((e) => notify(errorMessage(e), "error"))
      .finally(() => setProductsLoading(false));
  }, [notify]);
  useEffect(loadProducts, [loadProducts]);
  // Price, stock and visibility changes made by the store show up without a reload.
  useRealtime("customer-catalog", [{ table: "products" }], loadProducts);

  const [ordersLoaded, setOrdersLoaded] = useState(false);
  const loadOrders = useCallback(() => {
    fetchOrders({ customerId: profile.id })
      .then((list) => {
        setOrders(list);
        setOrdersLoaded(true);
      })
      .catch((e) => notify(errorMessage(e), "error"));
  }, [profile.id, notify]);
  useEffect(loadOrders, [loadOrders]);
  useRealtime(
    "customer-orders",
    [{ table: "orders", filter: `customer_id=eq.${profile.id}` }],
    loadOrders,
  );

  const loadVouchers = useCallback(() => {
    fetchVouchers()
      .then(setVouchers)
      .catch(() => setVouchers((v) => v ?? [])); // the shop works without them
  }, []);
  useEffect(loadVouchers, [loadVouchers]);
  useRealtime("customer-vouchers", vouchers === null ? [] : [{ table: "vouchers" }], loadVouchers);
  // The database already returns only today's vouchers; this also drops one that ends while the app is open.
  const today = manilaToday();
  const running =
    vouchers?.filter((v) => v.kind === "voucher" && v.active && v.starts_on <= today && today <= v.ends_on) ?? null;

  useEffect(() => writeJson(cartKey, cart), [cart, cartKey]);
  useEffect(() => writeJson(addressKey, address), [address, addressKey]);

  /** Save the delivery address locally right away and to the profile in the background. */
  const persistAddress = useCallback(
    async (next: SavedAddress) => {
      setAddress(next);
      const changes = {
        address: next.address.trim() || null,
        city: next.city.trim() || null,
        province: next.province.trim() || null,
      };
      await updateMyProfile(profile.id, changes);
      setProfile({ ...profile, ...changes });
    },
    [profile, setProfile],
  );

  const subtotal = cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const cartCount = cart.reduce((sum, item) => sum + item.quantity, 0);
  const firstOrder = !orders.some((o) => o.status !== "cancelled");
  const discount = firstOrder ? WELCOME_DISCOUNT : 0;

  const navigate = (next: Page) => {
    setPage(next);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };


  const addToCart = (product: Product, goToCart = false, amount = 1) => {
    const inCart = cart.find((item) => item.id === product.id)?.quantity ?? 0;
    if (inCart + amount > product.stock) {
      notify(product.stock ? `Only ${product.stock} left of ${product.name}` : `${product.name} is sold out`, "error");
      return;
    }
    setCart((current) =>
      inCart
        ? current.map((item) =>
            item.id === product.id ? { ...item, quantity: item.quantity + amount } : item,
          )
        : [...current, { ...product, quantity: amount }],
    );
    if (goToCart) navigate("checkout");
    else notify(`${product.name} added to cart`);
  };

  const updateQuantity = (id: number, amount: number) => {
    setCart((current) =>
      current.map((item) =>
        item.id === id
          ? { ...item, quantity: Math.min(item.stock, Math.max(1, item.quantity + amount)) }
          : item,
      ),
    );
  };

  const openProduct = (product: Product) => {
    setSelected(product);
    navigate("details");
  };

  const track = (orderId: string) => {
    setTrackingId(orderId);
    navigate("tracking");
  };

  const activeOrders = orders.filter((o) => activeStatuses.includes(o.status));

  // Bell notifications: the store approved an order, and an order left with a rider.
  const notices = useMemo(() => customerNotices(orders), [orders]);
  // While the app is open, a new one also pops up as a toast. What was already there when the
  // orders first loaded only counts as unread on the bell.
  const announced = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!ordersLoaded) return;
    if (!announced.current) {
      announced.current = new Set(notices.map((n) => n.id));
      return;
    }
    const fresh = notices.filter((n) => !announced.current!.has(n.id));
    fresh.forEach((n) => announced.current!.add(n.id));
    if (fresh.length) notify(fresh[0].title, "info");
  }, [notices, ordersLoaded, notify]);

  // Product details follow the live catalog (stock, price) instead of a stale snapshot.
  const liveSelected = selected ? (products.find((p) => p.id === selected.id) ?? selected) : null;

  /** Search from the home page: open whichever catalog actually has matches. */
  const searchFromHome = () => {
    const q = search.trim().toLowerCase();
    const hits = (type: Product["type"]) =>
      products.filter(
        (p) => p.type === type && (p.name.toLowerCase().includes(q) || p.category.toLowerCase().includes(q)),
      ).length;
    setActiveCategory("All");
    navigate(q && hits("food") === 0 && hits("grocery") > 0 ? "grocery" : "food");
  };

  return (
    <>
      <CustomerShell
        page={page}
        navigate={navigate}
        cartCount={cartCount}
        profile={profile}
        city={deliverToLabel(address)}
        onChat={() => setChatOpen(true)}
        notices={notices}
        onTrack={track}
      >
        {productsLoading && ["home", "food", "grocery"].includes(page) ? (
          <Spinner label="Loading the menu" />
        ) : (
          <>
            {page === "home" && (
              <Home
                products={products}
                navigate={navigate}
                openProduct={openProduct}
                addToCart={addToCart}
                search={search}
                setSearch={setSearch}
                onSearch={searchFromHome}
                activeOrder={activeOrders[0]}
                onTrack={track}
                vouchers={running ?? []}
              />
            )}
            {(page === "food" || page === "grocery") && (
              <Catalog
                products={products}
                type={page}
                search={search}
                setSearch={setSearch}
                activeCategory={activeCategory}
                setActiveCategory={setActiveCategory}
                openProduct={openProduct}
                addToCart={addToCart}
              />
            )}
          </>
        )}
        {page === "details" && liveSelected && (
          <ProductDetails
            key={liveSelected.id}
            product={liveSelected}
            addToCart={addToCart}
            navigate={navigate}
            city={deliverToLabel(address)}
          />
        )}
        {page === "cart" && (
          <Cart
            cart={cart}
            subtotal={subtotal}
            discount={discount}
            updateQuantity={updateQuantity}
            remove={(id) => setCart((items) => items.filter((item) => item.id !== id))}
            navigate={navigate}
          />
        )}
        {page === "checkout" && (
          <Checkout
            cart={cart}
            subtotal={subtotal}
            welcome={discount}
            vouchers={running}
            profile={profile}
            address={address}
            navigate={navigate}
            onPlaced={(order, details) => {
              persistAddress({ address: details.address, city: details.city, province: details.province }).catch(
                () => undefined, // the order went through; a failed address sync isn't worth an error
              );
              setCart([]);
              setLastOrder(order);
              setTrackingId(order.id);
              loadOrders();
              navigate("confirmation");
            }}
          />
        )}
        {page === "confirmation" && lastOrder && (
          <Confirmation order={lastOrder} profile={profile} navigate={navigate} onTrack={track} />
        )}
        {page === "tracking" && (
          <Tracking
            orderId={trackingId ?? activeOrders[0]?.id ?? null}
            navigate={navigate}
            notify={notify}
          />
        )}
        {page === "orders" && <MemberOrders orders={orders} navigate={navigate} onTrack={track} />}
        {page === "account" && (
          <Account
            profile={profile}
            setProfile={setProfile}
            orders={orders}
            address={address}
            saveAddress={persistAddress}
            navigate={navigate}
            notify={notify}
          />
        )}
      </CustomerShell>
      {chatOpen && (
        <Chatbot
          products={products}
          vouchers={running ?? []}
          hasActiveOrder={activeOrders.length > 0}
          onTrack={() => {
            setChatOpen(false);
            if (activeOrders[0]) track(activeOrders[0].id);
            else navigate("orders");
          }}
          onClose={() => setChatOpen(false)}
          openProduct={(product) => {
            setChatOpen(false);
            openProduct(product);
          }}
        />
      )}
    </>
  );
}

// ------------------------------------------------------------------ notifications

const NOTICE_DAYS = 7;
const NOTICE_LIMIT = 40;
const DAY_MS = 24 * 60 * 60 * 1000;
// Leaving "pending" for any of these means the store approved the order.
const approvedStatuses: Order["status"][] = ["confirmed", "preparing", "ready"];

/**
 * What a customer is told about, from the last week of their orders: the store approved an
 * order, and the order is out for delivery. Each happens once per order, so each order gives at
 * most one notice of each kind (the first time the order reached that step).
 */
function customerNotices(orders: Order[]): Notice[] {
  const since = Date.now() - NOTICE_DAYS * DAY_MS;
  const recent = (iso: string) => new Date(iso).getTime() >= since;
  const list: Notice[] = [];
  for (const order of orders) {
    const events = [...(order.order_events ?? [])].sort((a, b) => a.created_at.localeCompare(b.created_at));
    const approved = events.find((e) => approvedStatuses.includes(e.status));
    const onTheWay = events.find((e) => e.status === "out_for_delivery");
    const code = `#${order.code}`;
    if (approved && recent(approved.created_at)) {
      list.push({
        id: `approved-${order.id}`,
        at: approved.created_at,
        icon: "check",
        tone: "good",
        title: `Order ${code} approved`,
        text: "The store confirmed your order and is getting it ready.",
        orderId: order.id,
      });
    }
    if (onTheWay && recent(onTheWay.created_at)) {
      list.push({
        id: `out-${order.id}`,
        at: onTheWay.created_at,
        icon: "bike",
        tone: "info",
        title: `Order ${code} is out for delivery`,
        text: "Your rider is on the way. Tap to follow it live.",
        orderId: order.id,
      });
    }
  }
  return list.sort((a, b) => b.at.localeCompare(a.at)).slice(0, NOTICE_LIMIT);
}

// ------------------------------------------------------------------ shell

export function CustomerShell({
  page,
  navigate,
  cartCount,
  profile,
  city,
  onChat,
  notices,
  onTrack,
  children,
}: {
  page: Page;
  navigate: (page: Page) => void;
  cartCount: number;
  profile: Profile;
  city: string;
  onChat: () => void;
  notices: Notice[];
  onTrack: (orderId: string) => void;
  children: React.ReactNode;
}) {
  const nav = [
    { id: "home", label: "Home", icon: "home" },
    { id: "food", label: "Food", icon: "food" },
    { id: "grocery", label: "Grocery", icon: "bag" },
    { id: "orders", label: "Orders", icon: "orders" },
  ];
  return (
    <div className="customer-app">
      <header className="customer-header">
        <button onClick={() => navigate("home")}>
          <Logo />
        </button>
        <div className="header-location">
          <Icon name="location" />
          <div>
            <small>DELIVER TO</small>
            <strong>{city || "Set your address"}</strong>
          </div>
        </div>
        <nav>
          {nav.map((item) => (
            <button
              key={item.id}
              className={page === item.id ? "active" : ""}
              onClick={() => navigate(item.id as Page)}
            >
              {item.id === "orders" ? "My orders" : item.label}
            </button>
          ))}
        </nav>
        <div className="header-actions">
          <NotificationBell
            notices={notices}
            seenKey={`ae_customer_notices_seen_${profile.id}`}
            onPick={(n) => n.orderId && onTrack(n.orderId)}
            subtitle={`Last ${NOTICE_DAYS} days`}
            emptyText="We'll tell you here when the store approves your order and when it's out for delivery."
            footer={{ label: "See all my orders", onClick: () => navigate("orders") }}
          />
          <button className="header-cart" aria-label="Shopping cart" onClick={() => navigate("cart")}>
            <Icon name="cart" />
            {cartCount > 0 && <span>{cartCount}</span>}
          </button>
          <button className="avatar" onClick={() => navigate("account")} aria-label="My account">
            {initials(profile.full_name)}
          </button>
        </div>
      </header>
      <main className="customer-main">{children}</main>
      <button className="chat-fab" onClick={onChat}>
        <Icon name="chat" />
        <span>Ask Ailyn AI</span>
      </button>
      <nav className="bottom-nav">
        {nav.map((item) => (
          <button
            key={item.id}
            className={page === item.id ? "active" : ""}
            onClick={() => navigate(item.id as Page)}
          >
            <Icon name={item.icon} />
            <span>{item.label}</span>
          </button>
        ))}
        <button className={page === "cart" ? "active" : ""} onClick={() => navigate("cart")}>
          <span className="nav-cart">
            <Icon name="cart" />
            {cartCount > 0 && <b>{cartCount}</b>}
          </span>
          <span>Cart</span>
        </button>
      </nav>
    </div>
  );
}

// ------------------------------------------------------------------ home & catalog

export function Home({
  products,
  navigate,
  openProduct,
  addToCart,
  search,
  setSearch,
  onSearch,
  activeOrder,
  onTrack,
  vouchers = [],
}: {
  products: Product[];
  navigate: (p: Page) => void;
  openProduct: (p: Product) => void;
  addToCart: (p: Product) => void;
  search: string;
  setSearch: (value: string) => void;
  onSearch: () => void;
  activeOrder?: Order;
  onTrack: (id: string) => void;
  /** Vouchers running today. */
  vouchers?: Voucher[];
}) {
  const food = products.filter((p) => p.type === "food").slice(0, 4);
  const grocery = products.filter((p) => p.type === "grocery").slice(0, 4);
  return (
    <>
      {activeOrder && (
        <button className="active-order-banner content-width" onClick={() => onTrack(activeOrder.id)}>
          <span className="live-dot on" />
          <div>
            <strong>
              Order #{activeOrder.code} · {statusLabel[activeOrder.status]}
            </strong>
            <small>Tap to follow your delivery live</small>
          </div>
          <Icon name="arrow" />
        </button>
      )}
      <section className="home-hero content-width">
        <div className="hero-copy">
          <span className="promo-tag">₱30 OFF YOUR FIRST ORDER</span>
          <h1>
            Your cravings,
            <br />
            <em>delivered express.</em>
          </h1>
          <p>
            Great meals and fresh groceries from trusted local stores, all in one thoughtful
            delivery.
          </p>
          <div className="hero-buttons">
            <button className="button button-primary" onClick={() => navigate("food")}>
              Order food
            </button>
            <button className="button button-soft" onClick={() => navigate("grocery")}>
              Shop groceries
            </button>
          </div>
        </div>
        <img src="/assets/ailyns-hero.png" alt="Fresh groceries and a warm meal" />
      </section>
      {vouchers.length > 0 && (
        <section className="voucher-strip content-width" aria-label="Vouchers today">
          {vouchers.slice(0, 4).map((v) => (
            <div className="voucher-ticket" key={v.id}>
              <Icon name="ticket" size={22} />
              <div>
                <small>{v.title}</small>
                <strong>{describeDiscount(v)}</strong>
                <span>{voucherFinePrint(v)} · pick it at checkout</span>
              </div>
              <b>{v.code}</b>
            </div>
          ))}
        </section>
      )}
      <div className="mobile-search content-width">
        <SearchBar
          placeholder="Search meals, groceries, stores..."
          value={search}
          onChange={setSearch}
          onSearch={onSearch}
        />
      </div>
      <section className="content-width section-block">
        <div className="section-heading">
          <div>
            <p className="eyebrow">BROWSE YOUR WAY</p>
            <h2>What are you looking for?</h2>
          </div>
        </div>
        <div className="service-grid">
          <button className="service-card service-food" onClick={() => navigate("food")}>
            <div>
              <span>READY TO EAT</span>
              <h3>Food delivery</h3>
              <p>Local favorites, made fresh</p>
            </div>
            <Icon name="arrow" />
          </button>
          <button className="service-card service-grocery" onClick={() => navigate("grocery")}>
            <div>
              <span>MARKETPLACE</span>
              <h3>Groceries & more</h3>
              <p>Fresh picks and daily essentials</p>
            </div>
            <Icon name="arrow" />
          </button>
        </div>
      </section>
      {food.length > 0 && (
        <ProductSection
          title="Popular near you"
          eyebrow="CUSTOMER FAVORITES"
          products={food}
          openProduct={openProduct}
          addToCart={addToCart}
          navigate={navigate}
        />
      )}
      <section className="content-width perk-strip">
        <div>
          <span className="perk-icon">
            <Icon name="food" />
          </span>
          <p>
            <strong>Freshly prepared</strong>
            <small>Quality you can taste</small>
          </p>
        </div>
        <div>
          <span className="perk-icon">
            <Icon name="location" />
          </span>
          <p>
            <strong>Live rider tracking</strong>
            <small>Follow your order to the door</small>
          </p>
        </div>
        <div>
          <span className="perk-icon">
            <Icon name="bag" />
          </span>
          <p>
            <strong>One easy basket</strong>
            <small>Food and grocery together</small>
          </p>
        </div>
      </section>
      {grocery.length > 0 && (
        <ProductSection
          title="Pantry favorites"
          eyebrow="GROCERY BEST SELLERS"
          products={grocery}
          openProduct={openProduct}
          addToCart={addToCart}
          navigate={navigate}
        />
      )}
    </>
  );
}

export function ProductSection({
  title,
  eyebrow,
  products: items,
  openProduct,
  addToCart,
  navigate,
}: {
  title: string;
  eyebrow: string;
  products: Product[];
  openProduct: (p: Product) => void;
  addToCart: (p: Product) => void;
  navigate: (p: Page) => void;
}) {
  return (
    <section className="content-width section-block">
      <div className="section-heading">
        <div>
          <p className="eyebrow">{eyebrow}</p>
          <h2>{title}</h2>
        </div>
        <button onClick={() => navigate(items[0]?.type ?? "food")}>
          View all <Icon name="arrow" size={17} />
        </button>
      </div>
      <div className="product-grid">
        {items.map((product) => (
          <ProductCard
            key={product.id}
            product={product}
            openProduct={openProduct}
            addToCart={addToCart}
          />
        ))}
      </div>
    </section>
  );
}

export function ProductCard({
  product,
  openProduct,
  addToCart,
}: {
  product: Product;
  openProduct: (p: Product) => void;
  addToCart: (p: Product) => void;
}) {
  const soldOut = product.stock <= 0;
  return (
    <article className={`product-card ${soldOut ? "sold-out" : ""}`}>
      <button className="product-image" onClick={() => openProduct(product)}>
        <img src={product.image || FALLBACK_IMAGE} alt={product.name} onError={imgFallback} loading="lazy" />
        <span className="rating">★ {product.rating}</span>
        {soldOut && <span className="sold-out-tag">Sold out</span>}
      </button>
      <div className="product-info">
        <small>{product.category}</small>
        <button className="product-name" onClick={() => openProduct(product)}>
          {product.name}
        </button>
        <div className="price-row">
          <strong>{money(product.price)}</strong>
          <button
            aria-label={`Add ${product.name} to cart`}
            onClick={() => addToCart(product)}
            disabled={soldOut}
          >
            <Icon name="plus" size={18} />
          </button>
        </div>
      </div>
    </article>
  );
}

export function Catalog({
  products,
  type,
  search,
  setSearch,
  activeCategory,
  setActiveCategory,
  openProduct,
  addToCart,
}: {
  products: Product[];
  type: "food" | "grocery";
  search: string;
  setSearch: (v: string) => void;
  activeCategory: string;
  setActiveCategory: (v: string) => void;
  openProduct: (p: Product) => void;
  addToCart: (p: Product) => void;
}) {
  const [sortBy, setSortBy] = useState("Popular");
  const [showFilters, setShowFilters] = useState(false);
  const [inStockOnly, setInStockOnly] = useState(false);
  const [price, setPrice] = useState<(typeof priceRanges)[number]["id"]>("any");
  const relevantCategories =
    type === "food" ? ["All", "Meals", "Snacks", "Beverages"] : ["All", ...categories.slice(3)];
  const category = relevantCategories.includes(activeCategory) ? activeCategory : "All";
  const q = search.trim().toLowerCase();
  const range = priceRanges.find((r) => r.id === price) ?? priceRanges[0];
  const filtered = products.filter(
    (p) =>
      p.type === type &&
      (category === "All" || p.category === category) &&
      (!q || p.name.toLowerCase().includes(q) || p.category.toLowerCase().includes(q)) &&
      (!inStockOnly || p.stock > 0) &&
      p.price >= range.min &&
      p.price < range.max,
  );
  const activeFilters = (inStockOnly ? 1 : 0) + (price !== "any" ? 1 : 0);
  const sorted =
    sortBy === "Price: Low to high"
      ? [...filtered].sort((a, b) => a.price - b.price)
      : sortBy === "Price: High to low"
        ? [...filtered].sort((a, b) => b.price - a.price)
        : sortBy === "Top rated"
          ? [...filtered].sort((a, b) => b.rating - a.rating)
          : // Popular: the store's own order, with sold-out items moved to the end.
            [...filtered].sort((a, b) => Number(a.stock <= 0) - Number(b.stock <= 0));
  return (
    <div className="catalog-page content-width">
      <div className="catalog-heading">
        <div>
          <p className="eyebrow">
            {type === "food" ? "MADE FRESH, DELIVERED FAST" : "YOUR EVERYDAY MARKETPLACE"}
          </p>
          <h1>{type === "food" ? "Food delivery" : "Groceries & essentials"}</h1>
          <p>
            {type === "food"
              ? "Comfort food, local favorites and fresh meals for every craving."
              : "Fresh produce and pantry staples, selected with care."}
          </p>
        </div>
        <SearchBar
          placeholder={`Search ${type === "food" ? "dishes" : "products and categories"}...`}
          value={search}
          onChange={setSearch}
        />
      </div>
      <div className="catalog-toolbar">
        <div className="category-chips">
          {relevantCategories.map((c) => (
            <button key={c} className={category === c ? "active" : ""} onClick={() => setActiveCategory(c)}>
              {c}
            </button>
          ))}
        </div>
        <div className="toolbar-actions">
          <button
            className={showFilters || activeFilters ? "active" : ""}
            aria-expanded={showFilters}
            onClick={() => setShowFilters(!showFilters)}
          >
            <Icon name="filter" size={17} /> Filters
            {activeFilters > 0 && <b className="filter-count">{activeFilters}</b>}
          </button>
          <select aria-label="Sort products" value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
            <option>Popular</option>
            <option>Price: Low to high</option>
            <option>Price: High to low</option>
            <option>Top rated</option>
          </select>
        </div>
      </div>
      {showFilters && (
        <div className="filter-panel">
          <div>
            <strong>Price</strong>
            <div className="filter-chips">
              {priceRanges.map((r) => (
                <button key={r.id} className={price === r.id ? "active" : ""} onClick={() => setPrice(r.id)}>
                  {r.label}
                </button>
              ))}
            </div>
          </div>
          <label className="check-label">
            <input type="checkbox" checked={inStockOnly} onChange={(e) => setInStockOnly(e.target.checked)} />
            In stock only
          </label>
          {activeFilters > 0 && (
            <button
              className="link"
              onClick={() => {
                setPrice("any");
                setInStockOnly(false);
              }}
            >
              Clear filters
            </button>
          )}
        </div>
      )}
      <div className="catalog-layout">
        <aside>
          <h3>Categories</h3>
          {relevantCategories.map((c) => (
            <button key={c} className={category === c ? "active" : ""} onClick={() => setActiveCategory(c)}>
              {c}
              <span>›</span>
            </button>
          ))}
          <div className="sidebar-promo">
            <strong>₱30 off</strong>
            <p>Your first order gets an automatic welcome discount</p>
            <small>APPLIED AT CHECKOUT</small>
          </div>
        </aside>
        <section className="catalog-results">
          <div className="result-title">
            <p>
              <strong>{filtered.length} items</strong> available
            </p>
            <span>Delivering in 30–45 min</span>
          </div>
          <div className="product-grid">
            {sorted.map((product) => (
              <ProductCard key={product.id} product={product} openProduct={openProduct} addToCart={addToCart} />
            ))}
          </div>
          {filtered.length === 0 && (
            <div className="empty-state">
              <Icon name="search" size={32} />
              <h3>No products found</h3>
              <p>Try another search, category or filter.</p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

export function ProductDetails({
  product,
  addToCart,
  navigate,
  city,
}: {
  product: Product;
  addToCart: (p: Product, buy?: boolean, amount?: number) => void;
  navigate: (p: Page) => void;
  city: string;
}) {
  const [quantity, setQuantity] = useState(1);
  const soldOut = product.stock <= 0;
  return (
    <div className="details-page content-width">
      <button className="back-link" onClick={() => navigate(product.type)}>
        <Icon name="back" /> Back to {product.type}
      </button>
      <div className="details-grid">
        <div className="details-image">
          <img src={product.image || FALLBACK_IMAGE} alt={product.name} onError={imgFallback} />
          <span>FRESH PICK</span>
        </div>
        <div className="details-copy">
          <p className="eyebrow">{product.category}</p>
          <h1>{product.name}</h1>
          <div className="details-rating">
            <strong>★ {product.rating}</strong>
            <span>{product.review_count ? `From ${countLabel(product.review_count, "review")}` : "Customer rating"}</span>
          </div>
          <p className="details-price">{money(product.price)}</p>
          <p className="details-description">{product.description}</p>
          {product.ingredients && (
            <div className="info-box">
              <strong>{product.type === "food" ? "Ingredients" : "Product information"}</strong>
              <p>{product.ingredients}</p>
            </div>
          )}
          <div className="stock-row">
            <span className={product.stock < 10 ? "low" : ""}>
              {soldOut ? "Sold out" : product.stock < 10 ? "Low stock" : "In stock"}
            </span>
            <small>{product.stock} available</small>
          </div>
          <div className="quantity-label">
            Quantity
            <div className="quantity-control">
              <button aria-label="Decrease quantity" onClick={() => setQuantity(Math.max(1, quantity - 1))}>
                <Icon name="minus" size={17} />
              </button>
              <span aria-live="polite">{quantity}</span>
              <button
                aria-label="Increase quantity"
                onClick={() => setQuantity(Math.min(Math.max(1, product.stock), quantity + 1))}
              >
                <Icon name="plus" size={17} />
              </button>
            </div>
          </div>
          <div className="details-buttons">
            <button
              className="button button-primary"
              disabled={soldOut}
              onClick={() => addToCart(product, false, quantity)}
            >
              <Icon name="cart" /> Add to cart
            </button>
            <button
              className="button button-outline-primary"
              disabled={soldOut}
              onClick={() => addToCart(product, true, quantity)}
            >
              Buy now
            </button>
          </div>
          <div className="delivery-note">
            <Icon name="location" />
            <div>
              <strong>Delivery to {city || "your address"}</strong>
              <small>Estimated arrival in 30–45 minutes</small>
            </div>
          </div>
        </div>
      </div>
      <ProductReviews product={product} />
    </div>
  );
}

// ------------------------------------------------------------------ cart & checkout

export function Cart({
  cart,
  subtotal,
  discount,
  updateQuantity,
  remove,
  navigate,
}: {
  cart: CartItem[];
  subtotal: number;
  discount: number;
  updateQuantity: (id: number, n: number) => void;
  remove: (id: number) => void;
  navigate: (p: Page) => void;
}) {
  // No address yet: with distance pricing on this says "calculated at checkout".
  const quote = useDeliveryQuote(null);
  return (
    <div className="checkout-page content-width">
      <div className="page-title">
        <p className="eyebrow">YOUR ORDER</p>
        <h1>Shopping cart</h1>
        <p>
          {cart.length} {cart.length === 1 ? "item" : "items"} ready for delivery
        </p>
      </div>
      {cart.length ? (
        <div className="cart-layout">
          <section className="cart-list">
            {cart.map((item) => (
              <article className="cart-item" key={item.id}>
                <img src={item.image || FALLBACK_IMAGE} alt={item.name} onError={imgFallback} />
                <div className="cart-item-copy">
                  <small>{item.category}</small>
                  <h3>{item.name}</h3>
                  <p>{money(item.price)} each</p>
                  <button className="remove-mobile" onClick={() => remove(item.id)}>
                    Remove
                  </button>
                </div>
                <div className="quantity-control">
                  <button onClick={() => updateQuantity(item.id, -1)}>
                    <Icon name="minus" size={16} />
                  </button>
                  <span>{item.quantity}</span>
                  <button onClick={() => updateQuantity(item.id, 1)}>
                    <Icon name="plus" size={16} />
                  </button>
                </div>
                <strong>{money(item.price * item.quantity)}</strong>
                <button className="trash-button" onClick={() => remove(item.id)} aria-label={`Remove ${item.name}`}>
                  <Icon name="trash" />
                </button>
              </article>
            ))}
          </section>
          <OrderSummary
            subtotal={subtotal}
            fee={quote.status === "flat" ? quote.fee : null}
            feeText="At checkout"
            feeDetail={
              quote.status === "flat" || quote.status === "loading"
                ? undefined
                : `Based on distance: ${describeFeeRule(quote.rule)}.`
            }
            discount={discount}
          >
            <button className="button button-primary button-full" onClick={() => navigate("checkout")}>
              Proceed to checkout <Icon name="arrow" />
            </button>
          </OrderSummary>
        </div>
      ) : (
        <div className="empty-state">
          <Icon name="cart" size={40} />
          <h2>Your cart is empty</h2>
          <p>Discover something delicious or pick up your essentials.</p>
          <button className="button button-primary" onClick={() => navigate("home")}>
            Start shopping
          </button>
        </div>
      )}
    </div>
  );
}

export function OrderSummary({
  subtotal,
  fee,
  feeText = "Calculating…",
  feeDetail,
  discount,
  discountLabel = "First order discount",
  beforeTotal,
  children,
}: {
  subtotal: number;
  /** null while the fee isn't known yet: `feeText` is shown and the total leaves delivery out. */
  fee: number | null;
  feeText?: string;
  feeDetail?: string;
  discount: number;
  discountLabel?: string;
  /** Shown above the total, e.g. the voucher picker. */
  beforeTotal?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <aside className="order-summary">
      <h2>Order summary</h2>
      <div>
        <span>Subtotal</span>
        <strong>{money(subtotal)}</strong>
      </div>
      <div>
        <span>Delivery fee</span>
        <strong>{fee == null ? feeText : money(fee)}</strong>
      </div>
      {feeDetail && <p className="fee-detail">{feeDetail}</p>}
      {discount > 0 && (
        <div className="discount">
          <span>{discountLabel}</span>
          <strong>−{money(discount)}</strong>
        </div>
      )}
      {beforeTotal}
      <div className="summary-total">
        <span>{fee == null ? "Total before delivery" : "Total"}</span>
        <strong>{money(Math.max(0, subtotal + (fee ?? 0) - discount))}</strong>
      </div>
      {children}
      <p className="secure-note">Prices and stock are confirmed when you place the order</p>
    </aside>
  );
}

export function Checkout({
  cart,
  subtotal,
  welcome,
  vouchers,
  profile,
  address,
  navigate,
  onPlaced,
}: {
  cart: CartItem[];
  subtotal: number;
  /** The first-order discount this customer gets (0 after their first order). */
  welcome: number;
  /** Vouchers running today; null when vouchers aren't set up, which hides the picker. */
  vouchers: Voucher[] | null;
  profile: Profile;
  address: SavedAddress;
  navigate: (p: Page) => void;
  onPlaced: (order: Order, details: CheckoutDetails) => void;
}) {
  const [payment, setPayment] = useState<"cod" | "gcash">("cod");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [picking, setPicking] = useState(false);
  const [pin, setPin] = useState<LatLng | null>(null);
  const [pinHint, setPinHint] = useState<LatLng | null>(null);
  const [notice, setNotice] = useState("");
  const formRef = useRef<HTMLFormElement>(null);

  // The delivery fee follows the drop-off: the pin when there is one, else the typed address
  // looked up on the map (re-read when the customer leaves an address field).
  const [typed, setTyped] = useState<SavedAddress>(address);
  // Nothing is looked up until a barangay is chosen; the street alone isn't enough.
  const hasTypedAddress = !!barangayOf(typed.address);
  const looked = useGeocodedAddress(hasTypedAddress ? typed : null);
  // A map search that lands outside Mamburao doesn't count as finding the address.
  const lookedPoint = looked.point && inMamburao(looked.point) ? looked.point : null;
  const dropPoint: LatLng | null = pin ?? lookedPoint;
  const quote = useDeliveryQuote(dropPoint);
  const fee = quote.status === "ready" || quote.status === "flat" ? quote.fee : null;

  // Voucher or coupon. Checked by the database when applied and again when the order is placed;
  // the customer gets whichever saves more: the voucher or the first-order discount.
  const [applied, setApplied] = useState<CheckedVoucher | null>(null);
  const [voucherBusy, setVoucherBusy] = useState<string | null>(null);
  const [voucherError, setVoucherError] = useState("");
  const applyVoucher = async (raw: string) => {
    const code = normalizeCode(raw);
    if (!validCode(code)) {
      setVoucherError("Enter the voucher code, for example XMAS2026.");
      return;
    }
    setVoucherBusy(code);
    setVoucherError("");
    try {
      setApplied(await checkVoucher(code, subtotal, fee));
    } catch (err) {
      setVoucherError(errorMessage(err));
    } finally {
      setVoucherBusy(null);
    }
  };
  const voucherAmount = applied ? voucherDiscount(applied, subtotal, fee) : 0;
  const belowMin = !!applied && subtotal < Number(applied.min_spend);
  const feePending = applied?.discount_type === "free_delivery" && fee == null;
  const voucherWins = !!applied && !belowMin && (feePending || voucherAmount >= welcome);
  const discount = voucherWins ? voucherAmount : welcome;
  const voucherNote: { tone: "good" | "warn"; text: string } | null = !applied
    ? null
    : belowMin
      ? {
          tone: "warn",
          text: `Add ${money(Number(applied.min_spend) - subtotal)} more in items to use ${applied.code} (min. spend ${money(Number(applied.min_spend))}).`,
        }
      : feePending
        ? { tone: "good", text: "Free delivery: the fee comes off once it's worked out for your address." }
        : voucherWins
          ? { tone: "good", text: `You save ${money(voucherAmount)} with ${applied.code}.` }
          : {
              tone: "warn",
              text: `Your ${money(welcome)} first-order discount saves more, so it's used instead. Keep ${applied.code} for your next order.`,
            };

  const readTyped = (): SavedAddress => {
    const form = formRef.current;
    const field = (name: string) => String((form?.elements.namedItem(name) as HTMLInputElement | null)?.value ?? "");
    return mamburaoAddress(field("street"), field("barangay"));
  };
  const sameAddress = (a: SavedAddress, b: SavedAddress) =>
    a.address.trim() === b.address.trim() && a.city.trim() === b.city.trim() && a.province.trim() === b.province.trim();
  /** Re-price for the typed address. Returns true when it changed. */
  const syncTyped = () => {
    const next = readTyped();
    if (sameAddress(next, typed)) return false;
    setTyped(next);
    return true;
  };

  const openPicker = () => {
    setPicking(true);
    // Centre the map on the typed address while GPS (or the customer's tap) sets the pin.
    const typedNow = readTyped();
    if (barangayOf(typedNow.address)) {
      void geocodeOrderAddress(typedNow).then((point) => point && setPinHint(point));
    }
  };

  if (!cart.length) {
    return (
      <div className="checkout-page content-width">
        <div className="empty-state">
          <Icon name="cart" size={40} />
          <h2>Nothing to check out</h2>
          <p>Add something to your cart first.</p>
          <button className="button button-primary" onClick={() => navigate("home")}>
            Start shopping
          </button>
        </div>
      </div>
    );
  }

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const details: CheckoutDetails = {
      name: String(data.get("name") ?? ""),
      phone: String(data.get("phone") ?? ""),
      email: String(data.get("email") ?? ""),
      ...addressFromForm(data),
      notes: String(data.get("notes") ?? ""),
      payment,
    };
    setError("");
    setNotice("");
    const outside = municipalityError(String(data.get("municipality") ?? ""));
    if (outside) {
      setError(outside);
      return;
    }
    // The map refuses pins outside Mamburao; this is the last check before the order goes out.
    if (pin && !inMamburao(pin)) {
      setError(OUTSIDE_MAMBURAO);
      return;
    }
    // Never place an order on a fee the customer hasn't seen.
    if (!pin && syncTyped()) {
      setNotice("We updated the delivery fee for your address. Check it, then place your order.");
      return;
    }
    if (quote.status === "need-location" && !pin && looked.searching) {
      setNotice("Still finding your address on the map. Place your order once the delivery fee shows.");
      return;
    }
    if (quote.status === "need-location") {
      setError(
        hasTypedAddress
          ? "We couldn't find your address on the map. Pin your location so we can work out the delivery fee."
          : "Choose your barangay or pin your location so we can work out the delivery fee.",
      );
      if (!picking) openPicker();
      return;
    }
    if (quote.status === "loading" || quote.status === "measuring") {
      setNotice("Still working out the delivery fee. Place your order once it shows.");
      return;
    }
    const dropOff: DropOff | null = pin
      ? { lat: pin.lat, lng: pin.lng, pinned: true, roadKm: quote.status === "ready" ? quote.roadKm : null }
      : quote.status === "ready" && lookedPoint
        ? { lat: lookedPoint.lat, lng: lookedPoint.lng, pinned: false, roadKm: quote.roadKm }
        : null;
    setBusy(true);
    try {
      const order = await placeOrder(
        cart.map((item) => ({ product_id: item.id, quantity: item.quantity })),
        details,
        dropOff,
        voucherWins ? applied?.code : null,
      );
      onPlaced(order, details);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="checkout-page content-width" onSubmit={submit} ref={formRef}>
      <button type="button" className="back-link" onClick={() => navigate("cart")}>
        <Icon name="back" /> Back to cart
      </button>
      <div className="page-title">
        <p className="eyebrow">ALMOST THERE</p>
        <h1>Checkout</h1>
        <p>Review your details and place your order.</p>
      </div>
      <div className="checkout-layout">
        <section className="checkout-forms">
          <div className="form-card">
            <div className="form-card-title">
              <span>1</span>
              <div>
                <h2>Customer information</h2>
                <p>Your rider uses this to reach you.</p>
              </div>
            </div>
            <div className="field-grid">
              <label>
                Full name
                <input name="name" defaultValue={profile.full_name} required autoComplete="name" />
              </label>
              <label>
                Contact number
                <input name="phone" defaultValue={profile.phone ?? ""} required autoComplete="tel" placeholder="+63 917 123 4567" />
              </label>
              <label className="full-field">
                Email address
                <input name="email" type="email" defaultValue={profile.email ?? ""} autoComplete="email" />
              </label>
            </div>
          </div>
          <div className="form-card">
            <div className="form-card-title">
              <span>2</span>
              <div>
                <h2>Delivery address</h2>
                <p>
                  We deliver anywhere in {DELIVERY_CITY}, {DELIVERY_PROVINCE}.
                </p>
              </div>
            </div>
            <div className="field-grid">
              <AddressFields address={address.address} onChange={syncTyped} />
              <label className="full-field">
                Delivery notes
                <textarea name="notes" placeholder="Landmark, gate color, or other helpful notes" />
              </label>
              <div className="full-field pin-field">
                <div className="pin-field-head">
                  <div>
                    <strong>Drop-off pin</strong>
                    <small>
                      Your rider gets the exact spot, the live map draws the route to it, and the delivery fee is
                      worked out from it. The pin has to be inside Mamburao.
                    </small>
                  </div>
                  {picking ? (
                    <button
                      type="button"
                      className="button button-outline"
                      onClick={() => {
                        setPicking(false);
                        setPin(null);
                      }}
                    >
                      Remove pin
                    </button>
                  ) : (
                    <button type="button" className="button button-soft" onClick={openPicker}>
                      <Icon name="location" size={16} /> Pin my location
                    </button>
                  )}
                </div>
                {picking && (
                  <LocationPicker
                    value={pin}
                    onChange={(next) => {
                      setPin(next);
                      setError("");
                    }}
                    hint={pinHint}
                    locateOnMount
                  />
                )}
              </div>
            </div>
          </div>
          <div className="form-card">
            <div className="form-card-title">
              <span>3</span>
              <div>
                <h2>Payment method</h2>
                <p>Choose how you'd like to pay.</p>
              </div>
            </div>
            <PaymentOptions value={payment} onChange={setPayment} />
          </div>
        </section>
        <OrderSummary
          subtotal={subtotal}
          fee={quote.status === "ready" || quote.status === "flat" ? quote.fee : null}
          feeText={
            quote.status === "need-location" && !looked.searching
              ? hasTypedAddress
                ? "Pin your location"
                : "Choose your barangay"
              : "Calculating…"
          }
          feeDetail={
            quote.status === "ready"
              ? `${formatKm(quote.km)} from Ailyn's ${
                  pin
                    ? "to your pin"
                    : lookedPoint?.approximate
                      ? "(estimated from your barangay: pin your location for the exact fee)"
                      : "to your address"
                } · ${describeFeeRule(quote.rule)}`
              : quote.status === "need-location" && hasTypedAddress && !looked.searching
                ? "We couldn't find your address on the map. Pin your location to see the delivery fee."
                : undefined
          }
          discount={discount}
          discountLabel={voucherWins && applied ? `Voucher ${applied.code}` : "First order discount"}
          beforeTotal={
            vouchers !== null && (
              <VoucherBox
                vouchers={vouchers}
                applied={applied}
                note={voucherNote}
                busyCode={voucherBusy}
                error={voucherError}
                onApply={(code) => void applyVoucher(code)}
                onRemove={() => {
                  setApplied(null);
                  setVoucherError("");
                }}
              />
            )
          }
        >
          <div className="summary-items">
            {cart.slice(0, 3).map((item) => (
              <div key={item.id}>
                <img src={item.image || FALLBACK_IMAGE} alt="" onError={imgFallback} />
                <span>
                  {item.quantity}× {item.name}
                </span>
              </div>
            ))}
            {cart.length > 3 && <small>+{cart.length - 3} more</small>}
          </div>
          {error && <p className="form-error">{error}</p>}
          {notice && !error && <p className="form-note">{notice}</p>}
          <button className="button button-primary button-full" type="submit" disabled={busy}>
            {busy ? "Placing order…" : "Place order"}
          </button>
        </OrderSummary>
      </div>
    </form>
  );
}

/** Vouchers running today to tap, or a coupon code to type, inside the checkout summary. */
function VoucherBox({
  vouchers,
  applied,
  note,
  busyCode,
  error,
  onApply,
  onRemove,
}: {
  vouchers: Voucher[];
  applied: CheckedVoucher | null;
  note: { tone: "good" | "warn"; text: string } | null;
  busyCode: string | null;
  error: string;
  onApply: (code: string) => void;
  onRemove: () => void;
}) {
  const [code, setCode] = useState("");
  // This sits inside the checkout form, so Enter must apply the code, not place the order.
  const apply = () => {
    if (code.trim()) onApply(code);
  };
  const typing = busyCode != null && !vouchers.some((v) => v.code === busyCode);
  return (
    <section className="voucher-box" aria-label="Vouchers">
      <p className="voucher-box-head">
        <Icon name="ticket" size={17} /> Vouchers & coupons
      </p>
      {applied ? (
        <div className="voucher-applied">
          <span className="voucher-code">{applied.code}</span>
          <span>
            <strong>{applied.title}</strong>
            <small>{describeDiscount(applied)}</small>
          </span>
          <button type="button" onClick={onRemove}>
            Remove
          </button>
        </div>
      ) : (
        <>
          {vouchers.map((v) => (
            <button
              type="button"
              className="voucher-option"
              key={v.id}
              disabled={busyCode != null}
              onClick={() => onApply(v.code)}
            >
              <span className="voucher-code">{v.code}</span>
              <span>
                <strong>
                  {v.title} · {describeDiscount(v)}
                </strong>
                <small>{voucherFinePrint(v)}</small>
              </span>
              <b>{busyCode === v.code ? "…" : "Use"}</b>
            </button>
          ))}
          <span className="coupon-row">
            <input
              value={code}
              maxLength={20}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  apply();
                }
              }}
              placeholder="Have a coupon code?"
              aria-label="Coupon code"
              autoCapitalize="characters"
              autoComplete="off"
            />
            <button type="button" onClick={apply} disabled={!code.trim() || busyCode != null}>
              {typing ? "Checking…" : "Apply"}
            </button>
          </span>
        </>
      )}
      {note && <small className={`voucher-note ${note.tone}`}>{note.text}</small>}
      {error && <small className="voucher-note bad">{error}</small>}
    </section>
  );
}

export function Confirmation({
  order,
  profile,
  navigate,
  onTrack,
}: {
  order: Order;
  profile: Profile;
  navigate: (p: Page) => void;
  onTrack: (id: string) => void;
}) {
  const placed = new Date(order.created_at).getTime();
  const from = formatTime(new Date(placed + 30 * 60000).toISOString());
  const to = formatTime(new Date(placed + 45 * 60000).toISOString());
  return (
    <div className="confirmation">
      <span className="success-icon">
        <Icon name="check" size={42} />
      </span>
      <p className="eyebrow">ORDER PLACED</p>
      <h1>Thanks, {profile.full_name.split(" ")[0] || "friend"}!</h1>
      <p>
        Your order <strong>#{order.code}</strong> was sent to the store. Total{" "}
        <strong>{money(Number(order.total))}</strong>.
        {paymentState(order) === "unpaid" && " Pay it with GCash below so the store can confirm your order."}
      </p>
      <GcashPayCard order={order} />
      <div className="eta-card">
        <small>ESTIMATED DELIVERY</small>
        <strong>
          Today, {from}–{to}
        </strong>
        <span>You'll see every update live as the store and your rider work on it.</span>
      </div>
      <div className="confirmation-buttons">
        <button className="button button-primary" onClick={() => onTrack(order.id)}>
          Track your order
        </button>
        <button className="button button-outline" onClick={() => navigate("home")}>
          Back to home
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ tracking

export function Tracking({
  orderId,
  navigate,
  notify,
}: {
  orderId: string | null;
  navigate: (p: Page) => void;
  notify: Notify;
}) {
  const [order, setOrder] = useState<Order | null>(null);
  const [rider, setRider] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [showDetails, setShowDetails] = useState(false);

  const load = useCallback(async () => {
    if (!orderId) {
      setLoading(false);
      return;
    }
    try {
      const next = await fetchOrder(orderId);
      setOrder(next);
      setRider(next?.rider_id ? await fetchProfile(next.rider_id) : null);
    } catch (e) {
      notify(errorMessage(e), "error");
    } finally {
      setLoading(false);
    }
  }, [orderId, notify]);
  useEffect(() => {
    void load();
  }, [load]);
  useRealtime(
    `track-${orderId ?? "none"}`,
    orderId
      ? [
          { table: "orders", filter: `id=eq.${orderId}` },
          { table: "order_events", filter: `order_id=eq.${orderId}` },
        ]
      : [],
    () => void load(),
  );

  if (loading) return <Spinner label="Loading your order" />;
  if (!order) {
    return (
      <div className="tracking-page content-width">
        <div className="empty-state">
          <Icon name="location" size={40} />
          <h2>No active delivery</h2>
          <p>When you place an order you can follow it here, live.</p>
          <button className="button button-primary" onClick={() => navigate("orders")}>
            View my orders
          </button>
        </div>
      </div>
    );
  }

  const cancelled = order.status === "cancelled";
  const stageIndex = trackingStages.indexOf(order.status);
  const stageTime = (status: string) =>
    order.order_events?.find((e) => e.status === status)?.created_at;
  const eta = formatTime(new Date(new Date(order.created_at).getTime() + 45 * 60000).toISOString());

  return (
    <div className="tracking-page content-width">
      <div className="tracking-top">
        <div>
          <p className="eyebrow">LIVE ORDER TRACKING</p>
          <h1>Track your delivery</h1>
          <p>
            Order #{order.code} · placed {formatDateTime(order.created_at)}
          </p>
        </div>
        <div className="eta-big">
          <small>{cancelled ? "ORDER STATUS" : "ESTIMATED ARRIVAL"}</small>
          <strong>
            {cancelled ? "Cancelled" : order.status === "delivered" ? "Delivered" : `By ${eta}`}
          </strong>
        </div>
      </div>
      <div className="tracking-pay">
        <GcashPayCard order={order} />
      </div>
      <RateOrderCard order={order} rider={rider} />
      <div className="tracking-layout">
        <section className="tracking-card">
          <OrderMap order={order} rider={rider} height={360} />
          <div className="rider-strip">
            <span className="rider-avatar">{rider ? initials(rider.full_name) : <Icon name="bike" size={18} />}</span>
            <div>
              <strong>
                {rider ? rider.full_name : "Waiting for a rider"} <RiderRatingTag rider={rider} />
              </strong>
              <small>
                {rider
                  ? [rider.vehicle, rider.plate_number].filter(Boolean).join(" · ") || "Ailyn's Express rider"
                  : "The store will assign a rider once your order is confirmed."}
              </small>
            </div>
            {rider?.phone && (
              <a className="button button-soft" href={`tel:${rider.phone}`}>
                <Icon name="phone" size={17} /> Call rider
              </a>
            )}
          </div>
        </section>
        <aside className="timeline-card">
          <h2>Order status</h2>
          {cancelled ? (
            <div className="cancelled-note">
              <strong>This order was cancelled.</strong>
              <small>{order.order_events?.at(-1)?.note}</small>
            </div>
          ) : (
            trackingStages.map((stage, i) => {
              const done = i < stageIndex || (i === stageIndex && stage === "delivered");
              const current = i === stageIndex && stage !== "delivered";
              const at = stageTime(stage);
              return (
                <div className={`timeline-step ${i <= stageIndex ? "done" : ""} ${current ? "current" : ""}`} key={stage}>
                  <span>{done ? <Icon name="check" size={15} /> : i + 1}</span>
                  <div>
                    <strong>{statusLabel[stage]}</strong>
                    <small>{at ? formatTime(at) : current ? "In progress" : "Pending"}</small>
                  </div>
                </div>
              );
            })
          )}
        </aside>
      </div>
      {!!order.proof_photos?.length && (
        <section className="tracking-proof">
          <DeliveryProofView order={order} />
        </section>
      )}
      <section className="ordered-items">
        <div>
          <h2>Order details</h2>
          <p>
            {itemsSummary(order.order_items)} · {money(Number(order.total))} · {paymentLabel(order)}
          </p>
        </div>
        <div className="ordered-actions">
          {/* Once a GCash payment is sent, only the store can cancel (and refund). */}
          {order.status === "pending" && !["submitted", "verified"].includes(paymentState(order)) && (
            <button
              className="button button-outline"
              onClick={async () => {
                if (!window.confirm(`Cancel order #${order.code}?`)) return;
                try {
                  await cancelOrder(order.id);
                  notify("Order cancelled");
                  void load();
                } catch (e) {
                  notify(errorMessage(e), "error");
                }
              }}
            >
              Cancel order
            </button>
          )}
          <button className="button button-outline" onClick={() => setShowDetails(true)}>
            View order details
          </button>
        </div>
      </section>
      {showDetails && <OrderDetailsModal order={order} rider={rider} onClose={() => setShowDetails(false)} />}
    </div>
  );
}

export function MemberOrders({
  orders,
  navigate,
  onTrack,
}: {
  orders: Order[];
  navigate: (p: Page) => void;
  onTrack: (id: string) => void;
}) {
  const [details, setDetails] = useState<Order | null>(null);
  const [rating, setRating] = useState<Order | null>(null);
  return (
    <div className="member-orders content-width">
      <div className="page-title">
        <p className="eyebrow">YOUR ACCOUNT</p>
        <h1>My orders</h1>
        <p>Check delivery progress or revisit a previous order.</p>
      </div>
      {orders.length === 0 ? (
        <div className="empty-state">
          <Icon name="orders" size={40} />
          <h2>No orders yet</h2>
          <p>Your orders will show up here once you check out.</p>
          <button className="button button-primary" onClick={() => navigate("home")}>
            Start shopping
          </button>
        </div>
      ) : (
        <div className="member-order-list">
          {orders.map((order) => {
            const active = activeStatuses.includes(order.status);
            return (
              <article className="member-order-card" key={order.id}>
                <div className="member-order-heading">
                  <div>
                    <strong>#{order.code}</strong>
                    <small>{formatDateTime(order.created_at)}</small>
                  </div>
                  <span className={`order-status ${active ? "in-progress" : ""} ${order.status === "cancelled" ? "cancelled" : ""}`}>
                    {statusLabel[order.status]}
                  </span>
                </div>
                <p>{(order.order_items ?? []).map((i) => `${i.quantity}× ${i.name}`).join(", ")}</p>
                <div className="member-order-footer">
                  <strong>
                    {money(Number(order.total))} {order.payment_status && <PaymentTag order={order} short />}
                  </strong>
                  <div>
                    {active && (
                      <button className="button button-primary" onClick={() => onTrack(order.id)}>
                        Track order
                      </button>
                    )}
                    {canReview(order) && (
                      <button className="button button-soft" onClick={() => setRating(order)}>
                        <Icon name="star" size={16} /> Rate order
                      </button>
                    )}
                    <button className="button button-outline" onClick={() => setDetails(order)}>
                      Order details
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
      <button className="back-link" onClick={() => navigate("account")}>
        <Icon name="back" /> Back to my account
      </button>
      {details && <OrderDetailsModal order={details} onClose={() => setDetails(null)} />}
      {rating && <ReviewModal order={rating} rider={null} onClose={() => setRating(null)} />}
    </div>
  );
}

// ------------------------------------------------------------------ account

export function Account({
  profile,
  setProfile,
  orders,
  address,
  saveAddress: persistAddress,
  navigate,
  notify,
}: {
  profile: Profile;
  setProfile: (p: Profile) => void;
  orders: Order[];
  address: SavedAddress;
  saveAddress: (a: SavedAddress) => Promise<void>;
  navigate: (p: Page) => void;
  notify: Notify;
}) {
  const [editing, setEditing] = useState<"profile" | "address" | null>(null);
  const [busy, setBusy] = useState(false);
  const active = orders.filter((o) => activeStatuses.includes(o.status)).length;
  const saveProfile = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const changes = {
      full_name: String(data.get("name") ?? "").trim(),
      phone: String(data.get("phone") ?? "").trim() || null,
    };
    setBusy(true);
    try {
      await updateMyProfile(profile.id, changes);
      setProfile({ ...profile, ...changes });
      setEditing(null);
      notify("Profile saved");
    } catch (err) {
      notify(errorMessage(err), "error");
    } finally {
      setBusy(false);
    }
  };
  const saveAddress = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const outside = municipalityError(String(data.get("municipality") ?? ""));
    if (outside) {
      notify(outside, "error");
      return;
    }
    setBusy(true);
    try {
      await persistAddress(addressFromForm(data));
      setEditing(null);
      notify("Address saved");
    } catch (err) {
      notify(`Saved on this device only: ${errorMessage(err)}`, "error");
      setEditing(null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="account-page content-width">
      <div className="profile-card">
        <span className="profile-avatar">{initials(profile.full_name)}</span>
        <div>
          <p className="eyebrow">AILYN'S MEMBER</p>
          <h1>{profile.full_name || "Your profile"}</h1>
          <p>{[profile.email, profile.phone].filter(Boolean).join(" · ")}</p>
        </div>
        <button className="button button-outline" onClick={() => setEditing("profile")}>
          Edit profile
        </button>
      </div>
      <div className="account-grid">
        <button onClick={() => setEditing("address")}>
          <span>
            <Icon name="location" />
          </span>
          <div>
            <strong>Saved address</strong>
            <small>
              {address.address ? `${address.address}, ${DELIVERY_CITY}` : "Add your delivery address"}
            </small>
          </div>
          <Icon name="arrow" />
        </button>
        <button onClick={() => navigate("orders")}>
          <span>
            <Icon name="orders" />
          </span>
          <div>
            <strong>Order history</strong>
            <small>
              {active} active · {orders.length - active} previous
            </small>
          </div>
          <Icon name="arrow" />
        </button>
        <button onClick={() => navigate("cart")}>
          <span>
            <Icon name="cart" />
          </span>
          <div>
            <strong>My cart</strong>
            <small>Review saved items</small>
          </div>
          <Icon name="arrow" />
        </button>
        <button onClick={() => navigate("tracking")}>
          <span>
            <Icon name="map" />
          </span>
          <div>
            <strong>Live tracking</strong>
            <small>{active ? "Follow your active delivery" : "No delivery in progress"}</small>
          </div>
          <Icon name="arrow" />
        </button>
      </div>
      <button className="logout-customer" onClick={() => void signOut()}>
        <Icon name="logout" /> Log out
      </button>
      {editing && (
        <div className="modal-backdrop" onMouseDown={() => setEditing(null)}>
          <form
            className="info-modal"
            onMouseDown={(e) => e.stopPropagation()}
            onSubmit={editing === "profile" ? saveProfile : saveAddress}
          >
            <div className="modal-title">
              <div>
                <p className="eyebrow">YOUR ACCOUNT</p>
                <h2>{editing === "profile" ? "Edit profile" : "Delivery address"}</h2>
              </div>
              <button type="button" aria-label="Close" onClick={() => setEditing(null)}>
                <Icon name="close" />
              </button>
            </div>
            <div className="field-grid single">
              {editing === "profile" ? (
                <>
                  <label>
                    Full name
                    <input name="name" defaultValue={profile.full_name} required />
                  </label>
                  <label>
                    Mobile number
                    <input name="phone" defaultValue={profile.phone ?? ""} />
                  </label>
                </>
              ) : (
                <>
                  <AddressFields address={address.address} />
                  <p className="muted small-note">
                    We deliver anywhere in {DELIVERY_CITY}, {DELIVERY_PROVINCE}.
                  </p>
                </>
              )}
            </div>
            <div className="modal-buttons">
              <button type="button" className="button button-outline" onClick={() => setEditing(null)}>
                Cancel
              </button>
              <button className="button button-primary" disabled={busy}>
                {busy ? "Saving…" : "Save"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ misc

export function InfoModal({
  title,
  message,
  onClose,
}: {
  title: string;
  message: string;
  onClose: () => void;
}) {
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <section
        className="info-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="info-modal-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-title">
          <div>
            <p className="eyebrow">AILYN'S EXPRESS</p>
            <h2 id="info-modal-title">{title}</h2>
          </div>
          <button type="button" aria-label="Close dialog" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <p>{message}</p>
        <div className="modal-buttons">
          <button className="button button-primary" onClick={onClose}>
            Got it
          </button>
        </div>
      </section>
    </div>
  );
}

type ChatMessage = {
  from: "bot" | "user";
  text: string;
  /** Up to three product cards under the answer. */
  products?: Product[];
  action?: "track";
  /** The bot understood the question (false = generic fallback). Used for admin stats. */
  matched?: boolean;
};

const STOPWORDS = new Set(
  "the and you have what whats with for any can are your there some does how much want need get give show please this that about would which today sell buy order recommend suggest good something like best popular".split(
    " ",
  ),
);

export function Chatbot({
  products,
  vouchers = [],
  hasActiveOrder,
  onTrack,
  onClose,
  openProduct,
}: {
  products: Product[];
  /** Vouchers running today. */
  vouchers?: Voucher[];
  hasActiveOrder: boolean;
  onTrack: () => void;
  onClose: () => void;
  openProduct: (p: Product) => void;
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      from: "bot",
      text: "Hi, I'm Ailyn AI. I can help you find meals, groceries and product information, or check on your order. What can I find for you?",
    },
  ]);
  const [input, setInput] = useState("");
  const [thinking, setThinking] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const endRef = useRef<HTMLDivElement>(null);
  const store = useStoreSettings();

  useEffect(() => {
    let live = true;
    void fetchActiveSuggestionTexts().then((list) => live && setSuggestions(list));
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, thinking]);

  const answer = (question: string): ChatMessage => {
    const q = question.toLowerCase();
    const has = (...keys: string[]) => keys.some((k) => q.includes(k));
    const words = q.split(/[^a-z]+/).filter((w) => w.length > 2 && !STOPWORDS.has(w));
    const bot = (text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
      from: "bot",
      text,
      matched: true,
      ...extra,
    });

    if (!products.length) return bot("Our menu is still loading. Please try again in a moment.", { matched: false });

    if (has("where is my", "where's my", "wheres my", "track", "my order", "my rider", "order status")) {
      return hasActiveOrder
        ? bot("Your order is being handled right now. Tap below to follow it live, including your rider on the map.", {
            action: "track",
          })
        : bot("You don't have an active order at the moment. Your past orders are under “My orders”.", {
            action: "track",
          });
    }
    if (has("fee", "shipping", "delivery cost", "delivery charge", "how much is delivery")) {
      const rule = feeRule(store.settings);
      const byDistance = hasFeeRule(store.settings) && toLatLng(store.settings?.lat, store.settings?.lng) != null;
      return bot(
        byDistance
          ? `Delivery depends on how far you are from Ailyn's: ${describeFeeRule(rule)}. Checkout shows your exact fee once you enter your address or pin your location. For heavy or bulky orders your rider may adjust it, and you'll see the change and the reason on your order. Your first order gets ${money(WELCOME_DISCOUNT)} off automatically.`
          : `Delivery is a flat ${money(rule.baseFee)}, and your first order gets ${money(WELCOME_DISCOUNT)} off automatically.`,
      );
    }
    if (has("discount", "promo", "voucher", "coupon")) {
      const running = vouchers.map((v) => `${v.code} (${v.title}: ${describeDiscount(v)}, ${voucherFinePrint(v)})`);
      return bot(
        running.length
          ? `Vouchers running now: ${running.join("; ")}. Pick one at checkout. Your first order also gets ${money(WELCOME_DISCOUNT)} off, and you get whichever saves more.`
          : `There are no vouchers running right now. Your first order gets ${money(WELCOME_DISCOUNT)} off, applied automatically at checkout.`,
      );
    }
    if (has("gcash", "payment", "pay ", "cash", "cod")) {
      return bot(
        store.settings?.gcash_qr_path
          ? "You can pay cash on delivery, or with GCash: right after you place your order, scan our GCash QR on the order page and pay the exact total, then type the reference number and add a screenshot of your receipt. Your order stays pending until the store checks the payment, then it's confirmed."
          : "You can pay cash on delivery, or pay the rider with GCash when your order arrives.",
      );
    }
    if (has("how long", "eta", "arrive", "minutes", "how fast")) {
      return bot("Most deliveries arrive in 30–45 minutes. You can follow every step live once you order.");
    }
    if (has("cancel")) {
      return bot("You can cancel an order while it's still pending: open it in “My orders” and choose “Cancel order”.");
    }

    // Rank products by how well they match the question (name counts more than category).
    const ranked = products
      .map((p) => {
        const name = p.name.toLowerCase();
        const category = p.category.toLowerCase();
        const score = words.reduce((s, w) => s + (name.includes(w) ? 2 : 0) + (category.includes(w) ? 1 : 0), 0);
        return { p, score };
      })
      .filter((x) => x.score > 0)
      .sort(
        (a, b) =>
          b.score - a.score || Number(b.p.stock > 0) - Number(a.p.stock > 0) || b.p.rating - a.p.rating,
      )
      .map((x) => x.p);
    const match = ranked[0];

    if (match && has("ingredient", "what's in", "whats in", "what is in", "contain", "made of", "allerg")) {
      return bot(
        match.ingredients ? `${match.name} contains: ${match.ingredients}` : `${match.name}: ${match.description}`,
        { products: [match] },
      );
    }

    if (has("recommend", "suggest", "best", "popular", "what should", "hungry", "craving")) {
      const pool = (ranked.length ? ranked : products).filter((p) => p.stock > 0);
      const wantsFood = has("meal", "food", "eat", "lunch", "dinner", "breakfast", "hungry", "craving");
      const wantsGrocery = has("grocery", "groceries", "pantry");
      const typed = pool.filter((p) => (wantsFood ? p.type === "food" : wantsGrocery ? p.type === "grocery" : true));
      const pick = [...(typed.length ? typed : pool)].sort((a, b) => b.rating - a.rating)[0];
      if (pick) {
        return bot(`I recommend ${pick.name} (★ ${pick.rating}, ${money(pick.price)}). ${pick.description}`, {
          products: [pick],
        });
      }
    }

    if (match) {
      return bot(
        match.stock > 0
          ? `Yes! ${match.name} is available for ${money(match.price)} (${match.stock} in stock).`
          : `${match.name} is sold out right now. Check back soon!`,
        { products: [match] },
      );
    }

    if (/\b(hi|hello|hey|good (morning|afternoon|evening))\b/.test(q)) {
      return bot("Hello! Ask me about a dish, a grocery item, delivery fees or your order.");
    }

    const favorite = [...products].filter((p) => p.stock > 0).sort((a, b) => b.rating - a.rating)[0];
    return favorite
      ? {
          from: "bot",
          text: `I couldn't find that in our catalog. A customer favorite right now is ${favorite.name}, rated ${favorite.rating}.`,
          products: [favorite],
          matched: false,
        }
      : { from: "bot", text: "I couldn't find that in our catalog right now.", matched: false };
  };

  const send = async (question?: string) => {
    const value = (question ?? input).trim();
    if (!value || thinking) return;
    // The conversation so far (minus the greeting), so follow-ups like "how much is it?" make sense.
    const history: AiChatTurn[] = messages
      .slice(1)
      .slice(-8)
      .map((m) => ({ role: m.from === "user" ? "user" : "assistant", text: m.text }));
    setMessages((current) => [...current, { from: "user", text: value }]);
    setInput("");
    setThinking(true);

    let reply: ChatMessage;
    try {
      const ai = await askAilynAI(value, history);
      const byId = new Map(products.map((p) => [p.id, p]));
      reply = {
        from: "bot",
        text: ai.answer,
        products: ai.product_ids.map((id) => byId.get(id)).filter((p): p is Product => !!p),
        action: ai.show_order_tracking ? "track" : undefined,
        matched: ai.understood,
      };
      // The Edge Function already saved this question to chat_logs.
    } catch {
      // No Gemini key yet, rate limited or offline: answer from the built-in rules instead.
      reply = answer(value);
      logChat({
        question: value,
        answer: reply.text,
        product_id: reply.products?.[0]?.id ?? null,
        matched: reply.matched ?? false,
      });
    }
    setMessages((current) => [...current, reply]);
    setThinking(false);
  };

  return (
    <div className="chat-overlay" onMouseDown={onClose}>
      <aside className="chat-panel" onMouseDown={(e) => e.stopPropagation()}>
        <header>
          <span>
            <Icon name="chat" />
          </span>
          <div>
            <strong>Ailyn AI</strong>
            <small>
              <i /> Online · AI shopping assistant
            </small>
          </div>
          <button onClick={onClose} aria-label="Close chat">
            <Icon name="close" />
          </button>
        </header>
        <div className="chat-messages" aria-live="polite">
          {messages.map((message, i) => (
            <div key={i}>
              <div className={`message ${message.from}`}>{message.text}</div>
              {message.products?.map((product) => (
                <button key={product.id} className="chat-product" onClick={() => openProduct(product)}>
                  <img src={product.image || FALLBACK_IMAGE} alt="" onError={imgFallback} />
                  <div>
                    <small>{product.stock > 0 ? "RECOMMENDED" : "SOLD OUT"}</small>
                    <strong>{product.name}</strong>
                    <span>{money(product.price)}</span>
                  </div>
                  <Icon name="arrow" />
                </button>
              ))}
              {message.action === "track" && (
                <button className="button button-soft chat-action" onClick={onTrack}>
                  <Icon name="map" size={17} /> {hasActiveOrder ? "Track my order" : "View my orders"}
                </button>
              )}
            </div>
          ))}
          {thinking && (
            <div className="message bot typing" role="status" aria-label="Ailyn AI is typing">
              <span />
              <span />
              <span />
            </div>
          )}
          <div ref={endRef} />
        </div>
        {suggestions.length > 0 && (
          <div className="suggested">
            <span>Try asking</span>
            <div>
              {suggestions.map((q) => (
                <button key={q} disabled={thinking} onClick={() => void send(q)}>
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="chat-input">
          <input
            placeholder="Ask about food or groceries..."
            value={input}
            maxLength={500}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void send()}
          />
          <button onClick={() => void send()} disabled={thinking || !input.trim()}>
            Send
          </button>
        </div>
      </aside>
    </div>
  );
}
