"use strict";

const CACHE_DURATION = 30 * 60 * 1000;
const CACHE_PREFIX = "weather:v1:";
const UNIT_KEY = "weather:unit";
const RECENT_KEY = "weather:recent";
const memoryCache = new Map();
const form = document.getElementById("search-form");
const cityInput = document.getElementById("city-input");
const searchButton = form.querySelector('button[type="submit"]');
const unitButton = document.getElementById("unit-toggle");
const searchError = document.getElementById("search-error");
const requestStatus = document.getElementById("request-status");
const weatherStatus = document.getElementById("weather-status");
const selection = document.getElementById("city-selection");
const resultsList = document.getElementById("city-results");
const recentList = document.getElementById("recent-cities-list");
const noResults = document.getElementById("no-results");
let busy = false;
let storageUnavailable = false;
let displayedWeather = null;
let displayedCity = null;
let unit = readStorage(UNIT_KEY, "C") === "F" ? "F" : "C";
let recentCities = loadRecentCities();

// Read saved JSON without letting browser storage restrictions stop the app.
function readStorage(key, fallback) {
    try {
        const saved = localStorage.getItem(key);
        return saved === null ? fallback : JSON.parse(saved);
    } catch (error) {
        // Invalid JSON affects only this entry; blocked storage affects persistence.
        if (!(error instanceof SyntaxError)) storageUnavailable = true;
        return fallback;
    }
}

// Save JSON and report unavailable persistence without losing the weather view.
function writeStorage(key, value) {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
        storageUnavailable = true;
    }
}

// Use geographic coordinates rather than the spelling of a city's name.
function coordinateKey(city) {
    return CACHE_PREFIX + city.latitude + "," + city.longitude;
}

// Accept only locations with a name and valid numeric coordinates.
function validCity(city) {
    return Boolean(city && typeof city.name === "string" && city.name.trim() &&
        Number.isFinite(city.latitude) && Math.abs(city.latitude) <= 90 &&
        Number.isFinite(city.longitude) && Math.abs(city.longitude) <= 180);
}

// Keep only the small set of location fields needed by the interface.
function simplifyCity(city) {
    return {
        name: city.name,
        admin1: typeof city.admin1 === "string" ? city.admin1 : "",
        country: typeof city.country === "string" ? city.country : "",
        latitude: city.latitude,
        longitude: city.longitude
    };
}

// Validate and deduplicate saved recent cities before creating their buttons.
function loadRecentCities() {
    const saved = readStorage(RECENT_KEY, []);
    const cities = [];
    const seen = new Set();
    if (!Array.isArray(saved)) return cities;
    for (const city of saved) {
        if (!validCity(city) || seen.has(coordinateKey(city))) continue;
        seen.add(coordinateKey(city));
        cities.push(simplifyCity(city));
        if (cities.length === 5) break;
    }
    return cities;
}

// Show Persian messages inline using textContent instead of HTML strings.
function showMessage(element, message) {
    element.textContent = message;
    element.hidden = !message;
}

// Prevent overlapping requests from search, result buttons, and recent cities.
function setBusy(value) {
    busy = value;
    searchButton.disabled = value;
    searchButton.textContent = value ? "در حال دریافت…" : "جستجو";
    form.setAttribute("aria-busy", String(value));
    for (const button of document.querySelectorAll(".city-result, .recent-city-button")) {
        button.disabled = value;
    }
}

// Fetch JSON with a timeout and treat unsuccessful HTTP responses as failures.
async function fetchJSON(url) {
    const controller = new AbortController();
    const timer = setTimeout(function abortRequest() {
        // End a stalled request so controls become usable again.
        controller.abort();
    }, 15000);
    try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error("HTTP " + response.status);
        const data = await response.json();
        if (!data || typeof data !== "object" || data.error) {
            throw new Error("Invalid API response");
        }
        return data;
    } finally {
        clearTimeout(timer);
    }
}

// Check forecast structure while allowing null values for unavailable readings.
function validWeather(data) {
    if (!data || !data.current || !data.daily || ![0, 1].includes(data.current.is_day)) {
        return false;
    }
    const currentFields = ["temperature_2m", "apparent_temperature",
        "relative_humidity_2m", "wind_speed_10m", "weather_code"];
    for (const field of currentFields) {
        const value = data.current[field];
        if (value !== null && !Number.isFinite(value)) return false;
    }
    if (!Array.isArray(data.daily.time) || data.daily.time.length !== 7) return false;
    for (const date of data.daily.time) {
        if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
            !Number.isFinite(new Date(date).getTime())) return false;
    }
    for (const field of ["weather_code", "temperature_2m_max", "temperature_2m_min",
        "precipitation_probability_max"]) {
        const values = data.daily[field];
        if (!Array.isArray(values) || values.length !== 7) return false;
        for (const value of values) {
            if (value !== null && !Number.isFinite(value)) return false;
        }
    }
    return true;
}

// Ignore malformed cache entries and timestamps that are in the future.
function readCache(city) {
    const key = coordinateKey(city);
    const entry = memoryCache.get(key) || readStorage(key, null);
    if (!entry || !Number.isFinite(entry.receivedAt) || entry.receivedAt <= 0 ||
        entry.receivedAt > Date.now() || !validWeather(entry.data)) return null;
    return entry;
}

// Use English digits and keep missing measurements visibly unavailable.
function formatNumber(value, decimals = 0) {
    if (!Number.isFinite(value)) return "—";
    return value.toLocaleString("en-US", { maximumFractionDigits: decimals });
}

// Convert Celsius locally so a unit change never sends another API request.
function formatTemperature(celsius) {
    if (!Number.isFinite(celsius)) return "—";
    return formatNumber(unit === "F" ? celsius * 9 / 5 + 32 : celsius, 1);
}

// Map all requested WMO weather codes to the original Persian descriptions.
function weatherCondition(code, isDay = 1) {
    if (code === 0) return ["صاف", isDay === 0 ? "🌙" : "☀️"];
    if ([1, 2].includes(code)) return ["کمی ابری", isDay === 0 ? "☁️" : "🌤️"];
    if (code === 3) return ["ابری", "☁️"];
    if ([45, 48].includes(code)) return ["مه", "🌫️"];
    if ([51, 53, 55, 56, 57].includes(code)) return ["نم‌نم باران", "🌦️"];
    if ([61, 63, 65, 66, 67].includes(code)) return ["باران", "🌧️"];
    if ([71, 73, 75, 77].includes(code)) return ["برف", "❄️"];
    if ([80, 81, 82].includes(code)) return ["رگبار باران", "🌧️"];
    if ([85, 86].includes(code)) return ["رگبار برف", "🌨️"];
    if ([95, 96, 99].includes(code)) return ["رعد و برق", "⛈️"];
    return ["وضعیت نامشخص", "❔"];
}

// Give weather emojis the same accessible description as their visible text.
function setIcon(element, condition) {
    element.textContent = condition[1];
    element.setAttribute("aria-label", condition[0]);
    element.title = condition[0];
}

// Find today's date in the selected city's timezone rather than the browser's.
function cityToday(data) {
    try {
        return new Intl.DateTimeFormat("en-CA", {
            timeZone: data.timezone, year: "numeric", month: "2-digit", day: "2-digit"
        }).format(new Date());
    } catch (error) {
        return new Date(Date.now() + (data.utc_offset_seconds || 0) * 1000)
            .toISOString().slice(0, 10);
    }
}

// Fill the existing weather card and seven forecast cards without changing CSS colors.
function renderWeather(city, data) {
    const current = data.current;
    const condition = weatherCondition(current.weather_code, current.is_day);
    document.getElementById("current-city").textContent = city.name;
    document.getElementById("current-country").textContent = city.country ? "، " + city.country : "";
    document.getElementById("current-description").textContent = condition[0];
    setIcon(document.getElementById("current-icon"), condition);
    document.getElementById("current-temperature").textContent = formatTemperature(current.temperature_2m);
    document.getElementById("feels-like").textContent = formatTemperature(current.apparent_temperature);
    document.getElementById("humidity").textContent = formatNumber(current.relative_humidity_2m);
    document.getElementById("wind-speed").textContent = formatNumber(current.wind_speed_10m, 1);
    document.getElementById("wind-unit").textContent = "km/h";
    document.querySelector(".weather-card").classList.toggle("night", current.is_day === 0);

    const today = cityToday(data);
    const cards = document.querySelectorAll(".forecast-card");
    for (let index = 0; index < cards.length; index++) {
        const card = cards[index];
        const date = data.daily.time[index];
        card.querySelector(".day-name").textContent = date === today ? "امروز" :
            new Date(date).toLocaleDateString("fa-IR", { weekday: "long", timeZone: "UTC" });
        card.querySelector(".day-name").title = new Date(date)
            .toLocaleDateString("fa-IR-u-nu-latn", { timeZone: "UTC" });
        setIcon(card.querySelector(".weather-icon"), weatherCondition(data.daily.weather_code[index]));
        card.querySelector(".max-temperature").textContent = formatTemperature(data.daily.temperature_2m_max[index]);
        card.querySelector(".min-temperature").textContent = formatTemperature(data.daily.temperature_2m_min[index]);
        card.querySelector(".precipitation-probability").textContent = formatNumber(data.daily.precipitation_probability_max[index]);
    }
    for (const label of document.querySelectorAll(".temperature-unit")) {
        label.textContent = "°" + unit;
    }
    document.getElementById("current-weather").hidden = false;
    document.getElementById("forecast").hidden = false;
}

// Build recent-city buttons from the existing HTML template.
function renderRecentCities() {
    recentList.replaceChildren();
    document.getElementById("recent-cities").hidden = recentCities.length === 0;
    for (const city of recentCities) {
        const fragment = document.getElementById("recent-city-template").content.cloneNode(true);
        const button = fragment.querySelector("button");
        button.textContent = [city.name, city.admin1, city.country].filter(Boolean).join("، ");
        button.disabled = busy;
        button.addEventListener("click", function selectRecentCity() {
            // Reuse the saved coordinates and bypass geocoding entirely.
            loadCity(city);
        });
        recentList.append(fragment);
    }
}

// Move a successfully viewed city to the front and retain only five locations.
function rememberCity(city) {
    const updated = [simplifyCity(city)];
    for (const previous of recentCities) {
        if (coordinateKey(previous) !== coordinateKey(city)) updated.push(previous);
    }
    recentCities = updated.slice(0, 5);
    writeStorage(RECENT_KEY, recentCities);
    renderRecentCities();
}

// Display a forecast with its retrieval age and an explicit stale-data warning.
function displayForecast(city, entry, source) {
    displayedCity = city;
    displayedWeather = entry.data;
    renderWeather(city, entry.data);
    rememberCity(city);
    const minutes = formatNumber(Math.floor((Date.now() - entry.receivedAt) / 60000));
    let message = source === "fresh" ? "اطلاعات تازه از سرویس هواشناسی دریافت شد." :
        "اطلاعات از حافظهٔ موقت؛ دریافت‌شده در " + minutes + " دقیقه پیش.";
    if (source === "stale") message = "دادهٔ قدیمی — " + message;
    if (storageUnavailable) {
        message += " ذخیره‌سازی در مرورگر در دسترس نیست؛ اطلاعات پس از بستن صفحه حفظ نمی‌شود.";
    }
    showMessage(weatherStatus, message);
}

// Load fresh coordinate cache entries or request new data with a stale fallback.
async function obtainForecast(city) {
    const cached = readCache(city);
    if (cached && Date.now() - cached.receivedAt < CACHE_DURATION) {
        displayForecast(city, cached, "cache");
        return;
    }
    showMessage(requestStatus, "در حال دریافت وضعیت آب و هوا…");
    const url = new URL("https://api.open-meteo.com/v1/forecast");
    url.search = new URLSearchParams({
        latitude: city.latitude,
        longitude: city.longitude,
        current: "temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code,is_day",
        daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
        temperature_unit: "celsius",
        wind_speed_unit: "kmh",
        timezone: "auto",
        forecast_days: "7"
    }).toString();
    try {
        const data = await fetchJSON(url);
        if (!validWeather(data)) throw new Error("Incomplete forecast");
        const entry = { receivedAt: Date.now(), data: data };
        memoryCache.set(coordinateKey(city), entry);
        writeStorage(coordinateKey(city), entry);
        displayForecast(city, entry, "fresh");
    } catch (error) {
        showMessage(searchError, cached ?
            "دریافت اطلاعات تازه ممکن نشد. اتصال اینترنت یا سرویس هواشناسی را بررسی کنید؛ دادهٔ قدیمی نمایش داده می‌شود." :
            "دریافت وضعیت آب و هوا ممکن نشد. اتصال اینترنت یا سرویس هواشناسی را بررسی کرده و دوباره تلاش کنید.");
        if (cached) {
            displayForecast(city, cached, "stale");
        } else {
            // Do not leave another city's weather under a failed selection.
            displayedCity = null;
            displayedWeather = null;
            document.getElementById("current-weather").hidden = true;
            document.getElementById("forecast").hidden = true;
        }
    }
}

// Open a selected result or recent city while restoring controls on all paths.
async function loadCity(city) {
    if (busy) return;
    setBusy(true);
    selection.hidden = true;
    noResults.hidden = true;
    showMessage(searchError, "");
    try {
        cityInput.value = city.name;
        await obtainForecast(city);
    } finally {
        setBusy(false);
        showMessage(requestStatus, "");
    }
}

// Populate all matching names, provinces, and countries using the result template.
function renderResults(cities) {
    resultsList.replaceChildren();
    for (const city of cities) {
        const fragment = document.getElementById("city-result-template").content.cloneNode(true);
        fragment.querySelector(".city-name").textContent = city.name;
        fragment.querySelector(".province-name").textContent = city.admin1;
        fragment.querySelector(".country-name").textContent = city.country;
        const button = fragment.querySelector("button");
        button.disabled = busy;
        button.addEventListener("click", function selectSearchResult() {
            // Fetch weather only after the user chooses the intended location.
            loadCity(city);
        });
        resultsList.append(fragment);
    }
    selection.hidden = false;
}

// Handle Enter and submit without a reload or a request for blank input.
async function searchCities(event) {
    event.preventDefault();
    if (busy) return;
    selection.hidden = true;
    noResults.hidden = true;
    showMessage(searchError, "");
    const name = cityInput.value.trim();
    if (!name) {
        showMessage(searchError, "لطفاً نام شهر را وارد کنید.");
        cityInput.focus();
        return;
    }
    setBusy(true);
    showMessage(requestStatus, "در حال جستجوی شهر…");
    try {
        const url = new URL("https://geocoding-api.open-meteo.com/v1/search");
        url.search = new URLSearchParams({ name: name, count: "5", language: "fa" }).toString();
        const data = await fetchJSON(url);
        const cities = [];
        if (Array.isArray(data.results)) {
            for (const city of data.results) {
                if (validCity(city)) cities.push(simplifyCity(city));
            }
        }
        if (cities.length === 0) {
            noResults.hidden = false;
        } else if (cities.length === 1) {
            cityInput.value = cities[0].name;
            await obtainForecast(cities[0]);
        } else {
            renderResults(cities);
        }
    } catch (error) {
        showMessage(searchError, "جستجوی شهر ممکن نشد. اتصال اینترنت یا سرویس جستجو را بررسی کرده و دوباره تلاش کنید.");
    } finally {
        setBusy(false);
        showMessage(requestStatus, "");
    }
}

// Keep the active unit readable before and after the first weather request.
function updateUnitButton() {
    for (const option of unitButton.querySelectorAll("[data-unit]")) {
        option.classList.toggle("active", option.dataset.unit === unit);
    }
    unitButton.setAttribute("aria-label", "تغییر یکای دما به " + (unit === "C" ? "فارنهایت" : "سلسیوس"));
}

// Persist the preferred unit and redraw temperatures from the Celsius source.
function toggleUnit() {
    unit = unit === "C" ? "F" : "C";
    writeStorage(UNIT_KEY, unit);
    updateUnitButton();
    if (displayedWeather) renderWeather(displayedCity, displayedWeather);
    if (storageUnavailable) {
        showMessage(searchError, "ذخیرهٔ انتخاب یکا ممکن نیست؛ حافظهٔ مرورگر در دسترس نیست.");
    }
}

form.addEventListener("submit", searchCities);
unitButton.addEventListener("click", toggleUnit);
updateUnitButton();
renderRecentCities();
