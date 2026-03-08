import mysql from "mysql2/promise";

export async function POST(req) {
  try {
    const body = await req.json();

    const connection = await mysql.createConnection({
      host: "localhost",
      user: "root",
      password: "",
      database: "subsidy_system",
    });

    const query = `
      INSERT INTO subsidy_scheme
      (application_id, scheme_name, previous_subsidy, declaration)
      VALUES (?, ?, ?, ?)
    `;

    const values = [
      body.application_id,
      body.scheme_name.join(", "),  
      body.previous_subsidy,
      body.declaration
    ];

    await connection.execute(query, values);

    await connection.end();

    return Response.json({ success: true });

  } catch (error) {
    console.error(error);

    return Response.json({
      success: false,
      error: error.message
    });
  }
}