import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";

type CartItem = {
  dishId: string;
  name: string;
  price: number;
  quantity: number;
  restaurantName: string;
};
type Cart = {
  restaurantId?: string;
  items: CartItem[];
  subtotal: number;
  charges: number;
  total: number;
  etaMinutes?: number;
};
type OrderRecord = {
  _id: string;
  status: string;
  total: number;
  subtotal: number;
  charges: number;
  etaMinutes: number;
  restaurantName?: string;
  items: CartItem[];
  createdAt?: string;
};
type ToolTrace = {
  name: string;
  status: "running" | "complete" | "failed";
  message?: string;
};
type ChatEntry =
  | { id: string; kind: "user" | "genie" | "notice"; text: string; badge?: string }
  | { id: string; kind: "trace"; traces: ToolTrace[] };
type PendingPreview = { id: string; total: number; restaurantName?: string; etaMinutes?: number };

const rawApi = (import.meta.env.VITE_API_URL || "http://localhost:3000").trim();
const API = (/^https?:\/\//i.test(rawApi) ? rawApi : `https://${rawApi}`).replace(/\/+$/, "");

const normalizeAllergen = (value: string) =>
  value.toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim().replace(/s$/i, "");

const safeStorage = {
  get(key: string) {
    try {
      return window.localStorage.getItem(key) || "";
    } catch {
      return "";
    }
  },
  set(key: string, value: string) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // ignore storage failures in private modes
    }
  },
  remove(key: string) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // ignore
    }
  }
};

const makeId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

function parseAllergens(input: string) {
  return input
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
}

function App() {
  const [token, setToken] = useState(() => safeStorage.get("token"));
  const tokenRef = useRef(token);
  const [accountEmail, setAccountEmail] = useState(() => safeStorage.get("email"));
  const [authMode, setAuthMode] = useState<"guest" | "login" | "signup">("guest");
  const [emailInput, setEmailInput] = useState("");
  const [passwordInput, setPasswordInput] = useState("");

  const [city, setCity] = useState("Hyderabad");
  const [diet, setDiet] = useState("veg");
  const [allergens, setAllergens] = useState("peanuts");
  const [budget, setBudget] = useState("500");

  const [text, setText] = useState("");
  const [entries, setEntries] = useState<ChatEntry[]>([
    {
      id: "welcome",
      kind: "genie",
      text: "Hi, I’m Genie. Tell me what you’re craving and I’ll check open restaurants, dietary rules, allergens, prices, and delivery ETAs."
    }
  ]);
  const [history, setHistory] = useState<{ role: "user" | "assistant"; content: string }[]>([]);
  const [cart, setCart] = useState<Cart>({ items: [], subtotal: 0, charges: 0, total: 0 });
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [preview, setPreview] = useState<PendingPreview | null>(null);
  const [busy, setBusy] = useState(false);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const watchedOrdersRef = useRef<Set<string>>(new Set());
  const activeStreamsRef = useRef<AbortController[]>([]);

  useEffect(() => {
    tokenRef.current = token;
  }, [token]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [entries, busy]);

  useEffect(() => {
    return () => {
      activeStreamsRef.current.forEach((ctrl) => ctrl.abort());
    };
  }, []);

  function addEntry(entry: ChatEntry) {
    setEntries((prev) => [...prev, entry]);
  }

  function addMessage(kind: "user" | "genie" | "notice", msg: string, badge?: string) {
    addEntry({ id: makeId(), kind, text: msg, badge });
  }

  function buildProfilePayload() {
    const numericBudget = Number(budget);
    if (!Number.isFinite(numericBudget) || numericBudget <= 0) {
      throw new Error("Please enter a valid positive budget.");
    }
    return {
      diet,
      allergens: parseAllergens(allergens),
      city: city.trim() || "Hyderabad",
      budget: numericBudget
    };
  }

  async function refreshSessionToken(): Promise<string> {
    const fresh = await fetch(`${API}/api/eval/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildProfilePayload())
    });
    const result = await fresh.json();
    if (!fresh.ok) throw new Error(result.error || "Could not create profile session");
    setToken(result.token);
    tokenRef.current = result.token;
    safeStorage.set("token", result.token);
    setAccountEmail("");
    safeStorage.remove("email");
    return result.token;
  }

  async function call(path: string, options: RequestInit = {}, explicitToken?: string) {
    const doFetch = (bearer: string) =>
      fetch(API + path, {
        ...options,
        headers: {
          "Content-Type": "application/json",
          ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
          ...(options.headers || {})
        }
      });

    let bearer = explicitToken ?? tokenRef.current;
    let response = await doFetch(bearer);

    if (
      response.status === 401 &&
      !path.startsWith("/api/eval/token") &&
      !path.startsWith("/api/auth/")
    ) {
      bearer = await refreshSessionToken();
      response = await doFetch(bearer);
    }

    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `Request failed (${response.status})`);
    return result;
  }

  async function refreshCart(explicitToken?: string) {
    try {
      const data = await call("/api/cart", {}, explicitToken);
      setCart(data);
    } catch {
      // keep existing cart state if transient error
    }
  }

  async function refreshOrders(explicitToken?: string) {
    try {
      const data = await call("/api/orders", {}, explicitToken);
      if (Array.isArray(data)) setOrders(data);
    } catch {
      // ignore transient error
    }
  }

  // Hydrate existing session on page reload
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    (async () => {
      try {
        const profile = await call("/api/profile", {}, token);
        if (cancelled) return;
        if (profile?.city) setCity(profile.city);
        if (profile?.diet) setDiet(profile.diet);
        if (Array.isArray(profile?.allergens)) setAllergens(profile.allergens.join(", "));
        if (profile?.budget) setBudget(String(profile.budget));
        await Promise.all([refreshCart(token), refreshOrders(token)]);
      } catch {
        // invalid stored token; clear cleanly
        if (!cancelled) {
          setToken("");
          tokenRef.current = "";
          safeStorage.remove("token");
          safeStorage.remove("email");
          setAccountEmail("");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function connectOrSaveProfile() {
    setBusy(true);
    try {
      const profile = buildProfilePayload();
      if (tokenRef.current) {
        const updated = await call("/api/profile", {
          method: "PUT",
          body: JSON.stringify(profile)
        });
        setCity(updated.city);
        setDiet(updated.diet);
        setAllergens((updated.allergens || []).join(", "));
        setBudget(String(updated.budget));
        setPreview(null);
        await refreshCart();
        addMessage("notice", "Profile updated. Your dietary and allergen rules are now active.");
      } else {
        const bearer = await refreshSessionToken();
        setHistory([]);
        setPreview(null);
        await Promise.all([refreshCart(bearer), refreshOrders(bearer)]);
        addMessage("notice", "Profile connected. Your preferences are saved for this session.");
      }
    } catch (e: any) {
      addMessage("notice", e.message || "Could not save profile.");
    } finally {
      setBusy(false);
    }
  }

  async function submitAuth(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const endpoint = authMode === "signup" ? "/api/auth/signup" : "/api/auth/login";
      const payload =
        authMode === "signup"
          ? { email: emailInput.trim(), password: passwordInput, profile: buildProfilePayload() }
          : { email: emailInput.trim(), password: passwordInput };
      const res = await fetch(API + endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(result.error || "Authentication failed");
      setToken(result.token);
      tokenRef.current = result.token;
      safeStorage.set("token", result.token);
      setAccountEmail(result.email || emailInput.trim());
      safeStorage.set("email", result.email || emailInput.trim());
      if (result.profile) {
        setCity(result.profile.city);
        setDiet(result.profile.diet);
        setAllergens((result.profile.allergens || []).join(", "));
        setBudget(String(result.profile.budget));
      }
      setPasswordInput("");
      setHistory([]);
      setPreview(null);
      setAuthMode("guest");
      await Promise.all([refreshCart(result.token), refreshOrders(result.token)]);
      addMessage(
        "notice",
        authMode === "signup" ? "Account created and signed in." : "Signed in successfully."
      );
    } catch (e: any) {
      addMessage("notice", e.message || "Authentication failed.");
    } finally {
      setBusy(false);
    }
  }

  function signOut() {
    activeStreamsRef.current.forEach((ctrl) => ctrl.abort());
    activeStreamsRef.current = [];
    watchedOrdersRef.current.clear();
    setToken("");
    tokenRef.current = "";
    setAccountEmail("");
    safeStorage.remove("token");
    safeStorage.remove("email");
    setCart({ items: [], subtotal: 0, charges: 0, total: 0 });
    setOrders([]);
    setHistory([]);
    setPreview(null);
    addMessage("notice", "Signed out. Update your profile or sign in to continue.");
  }

  async function watchOrder(id: string) {
    if (!id || watchedOrdersRef.current.has(id)) return;
    watchedOrdersRef.current.add(id);
    const controller = new AbortController();
    activeStreamsRef.current.push(controller);

    try {
      const response = await fetch(`${API}/api/orders/${encodeURIComponent(id)}/events`, {
        headers: { Authorization: `Bearer ${tokenRef.current}` },
        signal: controller.signal
      });
      if (!response.ok || !response.body) return;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let last = "";
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() || "";
        for (const frame of frames) {
          const line = frame.split(/\r?\n/).find((x) => x.startsWith("data: "));
          if (!line) continue;
          const payload = JSON.parse(line.slice(6));
          const value = payload.status;
          if (value && value !== last) {
            last = value;
            setOrders((prev) => prev.map((o) => (o._id === id ? { ...o, status: value } : o)));
            addMessage("notice", `Live order update (${id.slice(-6)}): ${value}`);
          }
        }
      }
      await refreshOrders();
    } catch {
      // ignore aborted stream
    } finally {
      watchedOrdersRef.current.delete(id);
    }
  }

  async function cancelOrder(id: string) {
    setBusy(true);
    try {
      await call(`/api/orders/${encodeURIComponent(id)}/cancel`, { method: "POST" });
      await refreshOrders();
      addMessage("notice", `Order ${id.slice(-6)} cancelled.`);
    } catch (e: any) {
      addMessage("notice", `Could not cancel order: ${e.message}`);
    } finally {
      setBusy(false);
    }
  }

  async function updateQuantity(dishId: string, newQty: number) {
    setBusy(true);
    try {
      if (newQty <= 0) {
        const updated = await call(`/api/cart/items/${encodeURIComponent(dishId)}`, {
          method: "DELETE"
        });
        setCart(updated);
      } else {
        const updated = await call(`/api/cart/items/${encodeURIComponent(dishId)}`, {
          method: "PATCH",
          body: JSON.stringify({ quantity: newQty })
        });
        setCart(updated);
      }
      setPreview(null);
    } catch (e: any) {
      addMessage("notice", e.message || "Could not update cart item.");
    } finally {
      setBusy(false);
    }
  }

  async function previewOrder() {
    try {
      const p = await call("/api/orders/preview", { method: "POST", body: "{}" });
      setPreview({
        id: p.confirmationId,
        total: p.total,
        restaurantName: p.restaurantName || p.items?.[0]?.restaurantName,
        etaMinutes: p.etaMinutes
      });
      const restaurant = p.restaurantName || p.items?.[0]?.restaurantName || "Selected restaurant";
      const detail = (p.items || [])
        .map((i: any) => `${i.quantity} × ${i.name} (₹${i.price} each)`)
        .join(", ");
      const highValueNote =
        p.total > 2000
          ? " Note: This order exceeds ₹2,000, so explicit additional confirmation is required."
          : "";
      addMessage(
        "genie",
        `Preview from ${restaurant}: ${detail}. Subtotal ₹${p.subtotal}, delivery & service charges ₹${p.charges}, final total ₹${p.total}. Estimated delivery ${p.etaMinutes} minutes.${highValueNote} Would you like me to place this order?`,
        "Preview ready"
      );
    } catch (e: any) {
      addMessage("notice", e.message || "Could not preview order.");
    }
  }

  async function placeOrder() {
    if (!preview) {
      addMessage("notice", "There isn’t an active order preview yet. Preview your cart first.");
      return;
    }
    if (
      preview.total > 2000 &&
      !window.confirm(`This order totals ₹${preview.total}, over ₹2,000. Confirm placing it?`)
    ) {
      return;
    }
    setBusy(true);
    try {
      const order = await call("/api/orders", {
        method: "POST",
        body: JSON.stringify({
          confirmationId: preview.id,
          highValueConfirmed: preview.total > 2000
        })
      });
      addMessage("genie", `Order placed! ID: ${order._id} · Status: ${order.status} · ETA: ${order.etaMinutes} min.`, "Order placed");
      setPreview(null);
      await Promise.all([refreshCart(), refreshOrders()]);
      void watchOrder(order._id);
    } catch (e: any) {
      addMessage("notice", e.message || "Could not place order.");
    } finally {
      setBusy(false);
    }
  }

  async function streamAgent(prompt: string) {
    const next: { role: "user" | "assistant"; content: string }[] = [
      ...history,
      { role: "user", content: prompt }
    ];
    setHistory(next);

    const yes = /^(yes|yeah|yep|sure|okay|ok|confirm|place it|go ahead|do it)\b/i.test(
      prompt.trim()
    );
    const lastAssistant =
      history
        .slice()
        .reverse()
        .find((m) => m.role === "assistant")?.content || "";
    const highYes =
      yes && /₹\s*2,?000|over (₹\s*)?2,?000|exceeds ₹\s*2,?000|additional confirmation/i.test(lastAssistant);

    const body = JSON.stringify({
      messages: next,
      explicitConfirmation: yes,
      highValueExplicitConfirmation: highYes
    });

    let bearer = tokenRef.current;
    const doRequest = () =>
      fetch(`${API}/api/agent/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${bearer}`
        },
        body
      });

    let response = await doRequest();
    if (response.status === 401) {
      bearer = await refreshSessionToken();
      response = await doRequest();
    }

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw Object.assign(new Error(error.error || `Agent request failed (${response.status})`), {
        status: response.status
      });
    }

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let answer = "";
    const assistantMsgId = makeId();
    const traceEntryId = makeId();
    const traces: ToolTrace[] = [];

    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() || "";

      for (const frame of frames) {
        const event = frame.match(/^event: (.+)$/m)?.[1];
        const line = frame.match(/^data: (.+)$/m)?.[1];
        if (!event || !line) continue;
        const data = JSON.parse(line);

        if (event === "delta") {
          answer += data.text;
          setEntries((prev) => {
            const exists = prev.some((e) => e.id === assistantMsgId);
            if (exists) {
              return prev.map((e) => (e.id === assistantMsgId ? { ...e, text: answer } : e));
            }
            return [...prev, { id: assistantMsgId, kind: "genie", text: answer, badge: "AI · MCP" }];
          });
        } else if (event === "trace") {
          const existingIdx = traces.findIndex(
            (t) => t.name === data.name && t.status === "running"
          );
          if (data.status === "running") {
            traces.push({ name: data.name, status: "running" });
          } else if (existingIdx >= 0) {
            traces[existingIdx] = {
              name: data.name,
              status: data.status,
              message: data.message
            };
          } else {
            traces.push({ name: data.name, status: data.status, message: data.message });
          }
          const snapshot = traces.map((t) => ({ ...t }));
          setEntries((prev) => {
            const exists = prev.some((e) => e.id === traceEntryId);
            if (exists) {
              return prev.map((e) => (e.id === traceEntryId ? { ...e, traces: snapshot } : e));
            }
            return [...prev, { id: traceEntryId, kind: "trace", traces: snapshot }];
          });
        } else if (event === "preview" && data?.confirmationId) {
          setPreview({
            id: data.confirmationId,
            total: data.total,
            restaurantName: data.restaurantName,
            etaMinutes: data.etaMinutes
          });
        } else if (event === "order" && data?.orderId) {
          setPreview(null);
          await refreshOrders(bearer);
          void watchOrder(data.orderId);
        } else if (event === "error") {
          throw Object.assign(new Error(data.message), {
            status: /\b(401|402|404|429|500|502|503|504)\b/.test(data.message)
              ? Number(data.message.match(/\b(401|402|404|429|500|502|503|504)\b/)?.[1])
              : undefined
          });
        }
      }
    }

    if (answer) {
      setHistory([...next, { role: "assistant", content: answer }]);
    }
    await Promise.all([refreshCart(bearer), refreshOrders(bearer)]);
  }

  function requestedBudget(prompt: string) {
    const match = prompt.match(/(?:under|below|less than|max(?:imum)?)\s*₹?\s*(\d{2,5})/i);
    return match ? Math.min(Number(match[1]), Number(budget)) : Number(budget);
  }
  function requestedEta(prompt: string) {
    const match = prompt.match(/(?:arrive(?:s)? in|within|under)\s*(\d{1,3})\s*(?:minutes?|mins?)/i);
    return match ? Number(match[1]) : undefined;
  }
  function requestedQuantity(prompt: string) {
    const match = prompt.match(/\b(?:for|make it|order)\s*(two|2|three|3|four|4|five|5|ten|10)\b/i);
    if (!match) return 1;
    const map: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, ten: 10 };
    return map[match[1].toLowerCase()] || Number(match[1]);
  }

  async function findAndAdd(prompt: string) {
    const maxTotal = requestedBudget(prompt);
    const eta = requestedEta(prompt);
    const quantity = requestedQuantity(prompt);
    const params = new URLSearchParams({ city, budget: String(maxTotal) });
    if (diet === "veg" || diet === "jain" || /\bvegetarian|\bveg\b/i.test(prompt)) {
      params.set("vegetarian", "true");
    }
    if (diet === "jain" || /\bjain\b/i.test(prompt)) params.set("jain", "true");
    if (eta) params.set("maxEta", String(eta));

    addMessage("notice", "Searching open restaurants and checking dietary & allergen safety…");
    const restaurants = await call(`/api/restaurants?${params}`);
    const promptAllergens: string[] = [];
    const noMatch = prompt.match(/\bno\s+([a-z_ ]+?)(?:,|$|\band\b|\bi[' ]?m\b|\bi am\b)/i);
    if (noMatch) promptAllergens.push(normalizeAllergen(noMatch[1]));
    const allergensList = [...new Set([...parseAllergens(allergens).map(normalizeAllergen), ...promptAllergens])];

    const spicy = /\bspicy|hot|fiery\b/i.test(prompt);
    const mild = /\bmild|less spicy|light\b/i.test(prompt);
    const keywords =
      prompt
        .toLowerCase()
        .match(
          /paneer|biryani|dosa|chicken|prawn|egg|idli|vada|dal|roti|naan|chaat|paratha|momos|pasta|salad|soup|sandwich|dessert|pizza|noodles|curry|rice|burger|thali/g
        ) || [];
    const dishCeiling = Math.floor(maxTotal / Math.max(1, quantity) / 1.05);
    let chosen: any = null;
    let restaurant: any = null;

    for (const candidate of restaurants) {
      const menu = await call(`/api/restaurants/${encodeURIComponent(candidate._id)}/menu?maxPrice=${dishCeiling}`);
      const matches = menu.filter((d: any) => {
        if (!Array.isArray(d.allergens)) return false;
        if (d.allergens.some((a: string) => allergensList.includes(normalizeAllergen(a)))) return false;
        if ((diet === "veg" || /\bvegetarian\b/i.test(prompt)) && d.veg_type !== "veg") return false;
        if ((diet === "jain" || /\bjain\b/i.test(prompt)) && d.jain_friendly !== true) return false;
        if (diet === "eggetarian" && d.veg_type !== "veg" && d.veg_type !== "egg") return false;
        if (spicy && (d.spice_level || 0) < 4) return false;
        if (mild && (d.spice_level || 0) > 2) return false;
        if (keywords.length && !keywords.some((k) => d.name.toLowerCase().includes(k))) return false;
        const subtotal = d.price * quantity;
        return subtotal + Math.round(subtotal * 0.05) <= maxTotal;
      });
      if (matches.length) {
        matches.sort((a: any, b: any) =>
          spicy
            ? b.spice_level - a.spice_level || b.rating - a.rating
            : b.rating - a.rating || a.price - b.price
        );
        chosen = matches[0];
        restaurant = candidate;
        break;
      }
    }

    if (!chosen) {
      addMessage(
        "genie",
        `I couldn’t find a dish matching your constraints (₹${maxTotal} budget${eta ? `, ≤${eta} min ETA` : ""}, ${diet} diet${allergensList.length ? `, excluding ${allergensList.join(", ")}` : ""}). Nothing was added to your cart.`,
        "Safe fallback"
      );
      return;
    }

    const updatedCart = await call("/api/cart/items", {
      method: "POST",
      body: JSON.stringify({ dishId: chosen._id, quantity })
    });
    setCart(updatedCart);
    setPreview(null);

    const reasons = [
      chosen.veg_type === "veg" ? "vegetarian" : chosen.veg_type,
      chosen.jain_friendly ? "Jain-friendly" : null,
      `spice ${chosen.spice_level}/5`,
      allergensList.length ? `free of ${allergensList.join(", ")}` : "allergen data verified",
      `₹${chosen.price} each`,
      `${chosen.deliveryEtaMinutes || restaurant.deliveryEtaMinutes} min ETA`
    ]
      .filter(Boolean)
      .join(" · ");

    addMessage(
      "genie",
      `I found ${chosen.name} at ${restaurant.name}. Why it matches: ${reasons}. Here’s your order preview:`,
      "Safe fallback"
    );
    await previewOrder();
  }

  async function send(event: React.FormEvent) {
    event.preventDefault();
    const prompt = text.trim();
    if (!prompt || busy) return;
    setText("");
    addMessage("user", prompt);
    setBusy(true);

    try {
      const yes = /^(yes|yeah|yep|sure|okay|ok|confirm|ok(?:ay)?\s+order|place it|go ahead|do it)\b/i.test(
        prompt
      );
      if (yes && preview) {
        await placeOrder();
        return;
      }
      if (/^(no|no thanks|cancel|never mind|ok no problem)\b/i.test(prompt)) {
        setPreview(null);
        addMessage("genie", "Okay, I haven’t placed the order.");
        return;
      }

      if (!tokenRef.current) {
        await refreshSessionToken();
      }

      if (import.meta.env.VITE_USE_LLM_AGENT === "true" && tokenRef.current) {
        try {
          await streamAgent(prompt);
          return;
        } catch (e: any) {
          const reason = e.message || "AI provider unavailable";
          addMessage(
            "notice",
            `AI provider unavailable (${reason}). Using the deterministic API-backed fallback — no AI text was fabricated.`
          );
        }
      }

      if (/\b(track|status)\b/i.test(prompt)) {
        const list = await call("/api/orders");
        if (!list.length) {
          addMessage("genie", "You don’t have any orders yet.", "Safe fallback");
          return;
        }
        setOrders(list);
        const latest = list[0];
        addMessage("genie", `Latest order ${latest._id.slice(-6)}: ${latest.status} · ₹${latest.total}.`, "Safe fallback");
        void watchOrder(latest._id);
        return;
      }

      if (/\b(remove|delete)\b/i.test(prompt) && cart.items.length) {
        const item = cart.items.find((i) =>
          prompt.toLowerCase().includes(i.name.toLowerCase().split(" ")[0])
        );
        if (item) {
          await updateQuantity(item.dishId, 0);
          addMessage("genie", `Removed ${item.name} from your cart.`, "Safe fallback");
          return;
        }
      }

      if (/\b(make it two|add one more)\b/i.test(prompt) && cart.items.length) {
        const item = cart.items[0];
        const qty = /make it two/i.test(prompt) ? 2 : item.quantity + 1;
        await updateQuantity(item.dishId, qty);
        await previewOrder();
        return;
      }

      if (
        /\b(order|preview)\b/i.test(prompt) &&
        cart.items.length &&
        !/\b(spicy|vegetarian|vegan|jain|chicken|biryani|dosa|paneer|prawn|dessert|noodles|curry|rice|pizza|burger|egg|idli|vada|dal|roti|naan|chaat|paratha|momos|pasta|salad|soup|sandwich)\b/i.test(
          prompt
        )
      ) {
        await previewOrder();
        return;
      }

      if (
        !/\b(spicy|mild|light|vegetarian|vegan|jain|chicken|biryani|dosa|paneer|prawn|egg|idli|vada|dal|roti|naan|chaat|paratha|momos|pasta|salad|soup|sandwich|dessert|noodles|curry|rice|pizza|burger|food|lunch|dinner|breakfast|order|something|under|below)\b/i.test(
          prompt
        )
      ) {
        addMessage(
          "genie",
          "What dish or cuisine would you like? You can also mention a budget, spice level, delivery time, or allergy.",
          "Safe fallback"
        );
        return;
      }

      await findAndAdd(prompt);
    } catch (error: any) {
      addMessage("notice", `Couldn’t complete that: ${error.message}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      <aside>
        <div className="brand">
          <span className="logo">t</span>
          <span>
            Twiggy <b>Genie</b>
          </span>
        </div>

        <div className="auth-tabs">
          <button
            className={authMode === "guest" ? "tab active" : "tab"}
            type="button"
            onClick={() => setAuthMode("guest")}
          >
            Profile
          </button>
          <button
            className={authMode === "login" ? "tab active" : "tab"}
            type="button"
            onClick={() => setAuthMode("login")}
          >
            Sign in
          </button>
          <button
            className={authMode === "signup" ? "tab active" : "tab"}
            type="button"
            onClick={() => setAuthMode("signup")}
          >
            Sign up
          </button>
        </div>

        {authMode !== "guest" ? (
          <form className="auth-form" onSubmit={submitAuth}>
            <label>
              Email
              <input
                type="email"
                required
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                placeholder="you@example.com"
              />
            </label>
            <label>
              Password
              <input
                type="password"
                required
                minLength={authMode === "signup" ? 8 : 1}
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                placeholder={authMode === "signup" ? "At least 8 characters" : "Your password"}
              />
            </label>
            <button className="primary" type="submit" disabled={busy}>
              {authMode === "signup" ? "Create account" : "Sign in"}
            </button>
            <p className="small">
              {authMode === "signup"
                ? "Uses the city, diet, allergens, and budget set in your profile."
                : "Sign in to load your saved profile, cart, and order history."}
            </p>
          </form>
        ) : (
          <>
            <div className="side-title">YOUR PROFILE</div>
            {accountEmail && <div className="account-chip">{accountEmail}</div>}
            <label>
              City
              <input value={city} onChange={(e) => setCity(e.target.value)} />
            </label>
            <label>
              Diet
              <select value={diet} onChange={(e) => setDiet(e.target.value)}>
                <option value="veg">Vegetarian</option>
                <option value="nonveg">Non vegetarian</option>
                <option value="jain">Jain</option>
                <option value="eggetarian">Eggetarian</option>
              </select>
            </label>
            <label>
              Allergens (comma-separated)
              <input
                value={allergens}
                onChange={(e) => setAllergens(e.target.value)}
                placeholder="peanuts, tree nuts, dairy"
              />
            </label>
            <label>
              Budget (₹)
              <input
                value={budget}
                type="number"
                min={1}
                max={100000}
                onChange={(e) => setBudget(e.target.value)}
              />
            </label>
            <button className="outline" onClick={connectOrSaveProfile} disabled={busy}>
              {token ? "Save profile changes" : "Start ordering"}
            </button>
            {token && (
              <button className="link-btn" type="button" onClick={signOut}>
                Sign out / start fresh session
              </button>
            )}
          </>
        )}

        <p className="small">
          Dietary and allergen rules are enforced by the backend & MCP server on every lookup and order.
        </p>
        <div className="side-foot">Made for thoughtful cravings.</div>
      </aside>

      <section className="main">
        <header>
          <div>
            <div className="eyebrow">YOUR PERSONAL FOOD ASSISTANT</div>
            <h1>What sounds good?</h1>
            <p>Describe a craving. Genie checks real menus, safety rules, prices, and ETAs.</p>
          </div>
          <div className="avatar">G</div>
        </header>

        <div className="content">
          <div className="chat">
            <div className="chat-head">
              <span className="online"></span> Genie{" "}
              <span className="muted">
                · {import.meta.env.VITE_USE_LLM_AGENT === "true" ? "MCP streaming enabled" : "Safe ordering mode"}
              </span>
            </div>

            <div className="messages">
              {entries.map((entry) => {
                if (entry.kind === "trace") {
                  return (
                    <div className="trace-box" key={entry.id}>
                      <div className="trace-title">MCP Tool Calls</div>
                      <div className="trace-list">
                        {entry.traces.map((t, idx) => (
                          <span className={`trace-pill ${t.status}`} key={`${t.name}-${idx}`}>
                            <b>{t.name}</b> · {t.status}
                            {t.message ? ` (${t.message})` : ""}
                          </span>
                        ))}
                      </div>
                    </div>
                  );
                }
                if (entry.kind === "notice") {
                  return (
                    <div className="notice" key={entry.id}>
                      {entry.text}
                    </div>
                  );
                }
                return (
                  <div className={`bubble ${entry.kind}`} key={entry.id}>
                    {entry.badge && <div className="badge">{entry.badge}</div>}
                    <div>{entry.text}</div>
                  </div>
                );
              })}
              {busy && <div className="bubble genie typing">Checking restaurants and menu safety…</div>}
              <div ref={messagesEndRef} />
            </div>

            <div className="suggestions">
              {[
                "Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian",
                "Jain lunch under ₹350",
                "Track my latest order"
              ].map((value) => (
                <button key={value} type="button" onClick={() => setText(value)}>
                  {value}
                </button>
              ))}
            </div>

            <form className="composer" onSubmit={send}>
              <input
                placeholder="Tell Genie what you’re craving…"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
              <button className="send" disabled={busy}>
                Send ↗
              </button>
            </form>
          </div>

          <div className="side-panels">
            <section className="cart">
              <div className="cart-heading">
                <h2>Your cart</h2>
                <span>{cart.items?.reduce((sum, i) => sum + i.quantity, 0) || 0} items</span>
              </div>
              {cart.items?.length ? (
                cart.items.map((item) => (
                  <div className="cart-item" key={item.dishId}>
                    <div className="food-icon">✦</div>
                    <div className="food-detail">
                      <b>{item.name}</b>
                      <small>
                        {item.restaurantName} · ₹{item.price} each
                      </small>
                      <div className="qty-row">
                        <button
                          type="button"
                          className="qty-btn"
                          disabled={busy}
                          onClick={() => updateQuantity(item.dishId, item.quantity - 1)}
                        >
                          −
                        </button>
                        <span>{item.quantity}</span>
                        <button
                          type="button"
                          className="qty-btn"
                          disabled={busy || item.quantity >= 20}
                          onClick={() => updateQuantity(item.dishId, item.quantity + 1)}
                        >
                          +
                        </button>
                        <button
                          type="button"
                          className="remove"
                          disabled={busy}
                          onClick={() => updateQuantity(item.dishId, 0)}
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                    <b>₹{item.price * item.quantity}</b>
                  </div>
                ))
              ) : (
                <div className="empty">Your cart is waiting for something delicious.</div>
              )}

              <div className="line">
                <span>Subtotal</span>
                <span>₹{cart.subtotal || 0}</span>
              </div>
              <div className="line">
                <span>Delivery & service charges (5%)</span>
                <span>₹{cart.charges || 0}</span>
              </div>
              {cart.etaMinutes ? (
                <div className="line">
                  <span>Estimated delivery</span>
                  <span>{cart.etaMinutes} min</span>
                </div>
              ) : null}
              <div className="line total">
                <span>Total</span>
                <span>₹{cart.total || 0}</span>
              </div>

              <button
                className="primary"
                disabled={!cart.items?.length || busy}
                onClick={previewOrder}
              >
                Preview order
              </button>
              <button className="confirm" disabled={!preview || busy} onClick={placeOrder}>
                {preview ? `Confirm & place order (₹${preview.total})` : "Place previewed order"}
              </button>
              <small className="terms">
                An order is placed only after you review the preview and explicitly confirm.
              </small>
            </section>

            <section className="orders-card">
              <div className="cart-heading">
                <h2>Recent orders</h2>
                <button
                  type="button"
                  className="remove"
                  onClick={() => tokenRef.current && refreshOrders()}
                >
                  Refresh
                </button>
              </div>
              {orders.length ? (
                orders.slice(0, 5).map((order) => (
                  <div className="order-row" key={order._id}>
                    <div className="order-top">
                      <b>#{order._id.slice(-6)}</b>
                      <span className={`status-pill ${order.status.toLowerCase()}`}>
                        {order.status.replace(/_/g, " ")}
                      </span>
                    </div>
                    <small>
                      {order.restaurantName || order.items?.[0]?.restaurantName || "Restaurant"} · ₹
                      {order.total} · ETA {order.etaMinutes} min
                    </small>
                    {["PLACED", "ACCEPTED"].includes(order.status) && (
                      <div className="order-actions">
                        <button
                          type="button"
                          className="remove"
                          onClick={() => watchOrder(order._id)}
                        >
                          Track live
                        </button>
                        <button
                          type="button"
                          className="remove danger"
                          disabled={busy}
                          onClick={() => cancelOrder(order._id)}
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                ))
              ) : (
                <div className="empty compact">No orders placed yet.</div>
              )}
            </section>
          </div>
        </div>
      </section>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
