# 🛡️ TokenGuard: Token-Based Rate-Limiting Gateway

> **TokenGuard** is a high-performance, production-ready Node.js API Gateway designed to secure, proxy, rate limit, and log token consumption for Large Language Models (LLMs) like OpenAI, Anthropic, and other providers.

---

## 🚀 Key Features

*   **Secure API Authentication**: Verifies request access keys (`x-api-key` or `Authorization: Bearer <key>`) against database records.
*   **Atomic Rate Limiting**: Employs a Redis Token-Bucket algorithm (implemented in Lua) to ensure atomic read-decide-update operations, preventing race conditions under high concurrent loads.
*   **Intelligent LLM Proxying**: Proxies client requests to underlying LLM providers (e.g., OpenAI, Claude) and returns responses seamlessly.
*   **Smart Token Counting & Analytics**: Accurately parses and tracks token usage metrics (prompt + completion tokens) from LLM responses.
*   **Budget Guardrails**: Enforces daily and monthly token consumption budgets per API key.
*   **Asynchronous Logging**: Writes usage logs non-blocking to MongoDB to maintain low latency on proxy paths.

---

## 🛠️ Technology Stack

*   **Backend Framework**: Node.js & Express
*   **Database (Persistence & Logs)**: MongoDB & Mongoose
*   **State Store & Rate Limiter**: Redis (powered by `ioredis`)
*   **Containerization**: Docker & Docker Compose

---

## 🐳 Architecture & Services

When run via Docker Compose, **TokenGuard** spins up the following services:

| Service Name | Technology | Internal Port | Exposed Port | Description |
| :--- | :--- | :--- | :--- | :--- |
| **`api-gateway`** | Node.js / Express | `3000` | `3000` | The core gateway proxying client requests, verifying auth, checking limits, and forwarding to LLM endpoints. |
| **`redis`** | Redis | `6379` | `6380` | Handles atomic token-bucket operations and fast caching. |
| **`mongodb`** | MongoDB | `27017` | `27018` | Stores persistent database state (user accounts, keys, usage configurations, logs). |

---

## 💻 Local Setup & Installation

### Option 1: Running with Docker (Recommended)

The easiest way to boot up TokenGuard along with all database and caching dependencies:

1. **Configure Environment Variables:**
   Create a `.env` file by copying the example template:
   ```bash
   cp .env.example .env
   ```
   *(Make sure to update `LLM_API_KEY` in `.env` if you want to test live LLM forwarding, or keep the defaults for testing).*

2. **Start the Services:**
   Build the gateway container and boot all services (API Gateway, Redis, and MongoDB) in one command:
   ```bash
   docker compose up --build
   ```

---

### Option 2: Running Locally with Node.js

If you prefer to run the Node.js application directly on your local machine:

1. **Install NPM dependencies:**
   ```bash
   npm install
   ```

2. **Configure Environment Variables:**
   ```bash
   cp .env.example .env
   ```
   *(Note: Ensure you have a local instance of Redis running on port `6379` and MongoDB running on port `27017`, or update the connection URIs in your `.env` file).*

3. **Seed Mock Database Data:**
   Initialize your database with test API keys (`test-key-12345` and `test-key-67890`) and budget limits:
   ```bash
   npm run seed
   ```

4. **Start the Server:**
   Start the production server:
   ```bash
   npm start
   ```
   *Or start the application in development mode (with live hot-reload):*
   ```bash
   npm run dev
   ```

---

## 🧪 Testing the Gateway

A local testing script is provided to verify that the gateway, proxying, database logging, and token limits work under load.

With the server running, execute:
```bash
node scripts/test-gateway.js
```
