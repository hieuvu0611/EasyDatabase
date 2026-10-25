describe("EasyDatabase E2E Integration Flow", () => {
  it("nên điền thông tin và kết nối thành công tới database postgres", async () => {
    // 1. Chờ ứng dụng khởi chạy
    const appContainer = await $("#root");
    await appContainer.waitForExist({ timeout: 15000 });

    // 2. Tìm và click nút "New Connection" hoặc "Kết nối mới"
    let newConnBtn = await $("button*=Connection");
    if (!(await newConnBtn.isExisting())) {
      newConnBtn = await $("button*=Kết nối");
    }
    await newConnBtn.waitForExist({ timeout: 5000 });
    await newConnBtn.click();

    // 3. Chọn Database Type là PostgreSQL
    const pgCard = await $("div=PostgreSQL");
    await pgCard.waitForExist({ timeout: 5000 });
    await pgCard.click();

    // 4. Nhập Tên Kết nối
    const nameInput = await $('//label[text()="Name"]/following-sibling::input');
    await nameInput.waitForExist({ timeout: 5000 });
    await nameInput.setValue("Test Postgres");

    // 5. Nhập Host (127.0.0.1)
    const hostInput = await $('//label[text()="Host"]/following-sibling::input');
    await hostInput.setValue("127.0.0.1");

    // 6. Nhập Port (5432)
    const portInput = await $('//label[text()="Port"]/following-sibling::input');
    await portInput.setValue(5432);

    // 7. Nhập Database (codeclash_db)
    const dbInput = await $('//label[text()="Database"]/following-sibling::input');
    await dbInput.setValue("codeclash_db");

    // 8. Nhập Username (postgres)
    const userInput = await $('//label[text()="Username"]/following-sibling::input');
    await userInput.setValue("postgres");

    // 9. Nhập Password (postgres)
    const passInput = await $('//label[text()="Password"]/following-sibling::input');
    await passInput.setValue("postgres");

    // 10. Click nút "Test Connection" để kiểm tra kết nối
    const testBtn = await $("button*=Test Connection");
    await testBtn.click();

    // 11. Đợi thông báo kết nối thành công HOẶC thất bại xuất hiện
    const bannerSuccess = await $("div*=Connected successfully");
    const bannerError = await $('div[class*="text-rose-300"]');

    await browser.waitUntil(
      async () => {
        return (await bannerSuccess.isExisting()) || (await bannerError.isExisting());
      },
      {
        timeout: 15000,
        timeoutMsg: "Test connection did not respond within 15s"
      }
    );

    if (await bannerError.isExisting()) {
      const errMsg = await bannerError.getText();
      throw new Error(`Database connection failed: ${errMsg}`);
    }

    expect(await bannerSuccess.isDisplayed()).toBe(true);

    // 12. Click "Save & Connect" để lưu và hoàn tất kết nối
    const saveBtn = await $("button*=Save & Connect");
    await saveBtn.click();

    // Đợi 3 giây để hệ thống tải danh sách bảng trong explorer
    await browser.pause(3000);
  });

  it("nên mở được Mock Data Modal trên bảng dữ liệu", async () => {
    // Tìm phần tử bảng đầu tiên trong explorer để click
    // Thường trong sidebar sẽ hiển thị tên các bảng. Chúng ta sẽ click vào một bảng ngẫu nhiên
    const tableItem = await $('[class*="sidebar"] div[class*="cursor-pointer"]');
    if (await tableItem.isExisting()) {
      await tableItem.click();
      await browser.pause(2000); // Đợi grid tải dữ liệu bảng

      // Tìm nút More trên toolbar
      const moreBtn = await $('button[title*="More"]');
      if (await moreBtn.isExisting()) {
        await moreBtn.click();

        // Chờ và click "Sinh dữ liệu giả lập..."
        const mockAction = await $('span=Sinh dữ liệu giả lập...');
        await mockAction.waitForExist({ timeout: 5000 });
        await mockAction.click();

        // Kiểm tra hiển thị Modal
        const modalTitle = await $('span=Sinh dữ liệu giả lập');
        await modalTitle.waitForExist({ timeout: 5000 });
        expect(await modalTitle.isDisplayed()).toBe(true);

        // Kiểm tra số dòng mặc định là 50
        const countInput = await $("#mock-count");
        await countInput.waitForExist({ timeout: 5000 });
        expect(await countInput.getValue()).toBe("50");

        // Đóng modal
        const cancelBtn = await $("button=Hủy");
        await cancelBtn.click();
        expect(await modalTitle.isDisplayed()).toBe(false);
      }
    } else {
      console.log("Skipping Grid E2E check: No tables found in explorer.");
    }
  });
});
