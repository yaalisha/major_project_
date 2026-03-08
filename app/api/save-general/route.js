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

    // STEP 1: Create new application
    const [appResult] = await connection.execute(
      "INSERT INTO applications (user_id, status) VALUES (?, ?)",
      [1, "draft"]
    );

    const application_id = appResult.insertId;

    // STEP 2: Insert general info
    const query = `
      INSERT INTO beneficiary_general
      (application_id, first_name, middle_name, last_name, dob_bs, gender, phone)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `;

    const values = [
      application_id,
      body.first_name,
      body.middle_name,
      body.last_name,
      body.dob_bs,
      body.gender,
      body.phone,
    ];

    await connection.execute(query, values);

    await connection.end();

    return Response.json({
      success: true,
      application_id: application_id,
    });

  } catch (error) {
    console.error(error);

    return Response.json({
      success: false,
      error: error.message,
    });
  }
}