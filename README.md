

# GAmazon 🛒

## About the project

GAmazon is a web-based shopping and logistics system. The main idea is to combine online shopping with parcel delivery and tracking in one application.

Users can browse products, create orders, track their parcels and manage their accounts. There are also different roles, such as Customer, Manager and Admin, with different permissions.

We created this project as part of our Database course to practice working with databases and connecting them to a real application.

## What can you do?

- Browse products and search by category.
- Register and login to your account.
- Create and manage orders.
- Track parcel status.
- Manage couriers and delivery routes.
- Work with different user roles.
- View activity logs.
- Upload and manage files.

## Technologies we used

**Frontend**
- HTML
- CSS
- JavaScript

**Backend**
- Node.js
- Express.js
- REST API
- JWT
- bcrypt
- Zod

**Database**
- PostgreSQL
- Redis for caching

## How it works

The application has three main parts:

1. **Frontend:** The part users interact with. It displays products, orders and other information.
2. **Backend:** Handles requests, checks user permissions and communicates with the database.
3. **Database:** Stores information about users, customers, orders, parcels, couriers and deliveries.

The frontend sends HTTP requests to our backend. The backend processes them and uses SQL queries to get or update information in PostgreSQL. After that, it sends a response back to the frontend.

## Database

We use PostgreSQL because our project has many related entities and relationships.

Some of the main entities are:

- Users
- Customers
- Orders
- Parcels
- Couriers
- Routes
- Route stops
- Delivery requests
- Parcel status history
- Activity logs

We use primary keys and foreign keys to connect the tables. We also use constraints and indexes to keep the data organized and improve query performance.

## Project structure

```text
GAmazon/
│
├── frontend/
│
└── backend/
    ├── server.js
    ├── db.js
    ├── cache.js
    ├── routes/
    ├── middleware/
    ├── migrations/
    └── tests/
```

## Running the project

First, install Node.js (version 20 or higher) and PostgreSQL.

Clone the repository:

```bash
git clone YOUR_REPOSITORY_URL
```

Go to the backend folder:

```bash
cd backend
npm install
```

Create a `.env` file with your database connection settings and JWT secret.

Example:

```env
PORT=3000
DB_HOST=localhost
DB_PORT=5432
DB_NAME=logistics
DB_USER=postgres
DB_PASSWORD=your_password
JWT_SECRET=your_secret
```

Make sure your PostgreSQL database is created and the required SQL migrations are applied.

Start the server:

```bash
npm run dev
```

The API should now be available at `http://localhost:3000`.

## What we learned

During this project we got more experience with SQL, database relationships, backend development and API integration.

We also had some problems with connecting different parts of the application and keeping data consistent. Fixing these problems helped us understand better how a real backend works.

## Future improvements

There are still things we would like to improve:

- Better integration between frontend and backend.
- More advanced delivery route optimization.
- Real-time parcel tracking.
- More testing.
- Better performance for large amounts of data.



**GAmazon** is still a student project, but we tried to make it look and work like a real logistics platform.


# Technical Document
[GAmazon_Technical_Documentation_Fill_In.docx](https://github.com/user-attachments/files/35691007/GAmazon_Technical_Documentation_Fill_In.docx)
# Report:
[GAmazon_Project_Report.docx](https://github.com/user-attachments/files/35690836/GAmazon_Project_Report.docx)



