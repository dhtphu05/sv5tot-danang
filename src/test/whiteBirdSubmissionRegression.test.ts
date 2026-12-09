import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  validateWhiteBirdReadiness,
  submitWhiteBirdApplication,
  hydrateWhiteBirdStore,
  createWhiteBirdApplication,
  cacheWhiteBirdApplication,
  getSubmittedWhiteBirdApplicationsForUdn,
  updateWhiteBirdWB01,
  updateWhiteBirdWB02,
  updateWhiteBirdWB03,
  addWhiteBirdEvidence,
  removeWhiteBirdEvidence,
  updateWhiteBirdEvidenceCategory,
  updateWhiteBirdEvidenceMetadata,
  synthesizeTruyenLuaWb03Summary,
  getAllWhiteBirdApplications,
  syncApplicationWithProfile,
  requestWhiteBirdSupplementFromUdn,
} from '../components/white-bird/whiteBirdStore.js';
import { StudentProfileDto } from '../entities/application/studentApplicationTypes.js';
import { normalizeWhiteBirdReview } from '../staff/components/school/programReviewData.js';
import {
  WhiteBirdApplication,
  WhiteBirdEvidenceItem,
  WhiteBirdOfficerTerm,
  WhiteBirdAnnualAchievement,
  calculateOfficerServiceMonths,
  checkConsecutiveAnnualAchievements,
  evaluateTruyenLuaPosition,
  isValidOptionalHttpUrl,
} from '../components/white-bird/whiteBirdTypes.js';

describe('White Bird Application — WB03 Optional for UOM_MAM & WB02 Refinement Regression Suite', () => {
  function mockEv(id: string, name: string, fileType = 'pdf'): WhiteBirdEvidenceItem {
    return {
      id,
      name,
      fileType,
      size: '1.5 MB',
      uploadedAt: '01/11/2026',
      status: 'has_evidence',
      url: `/blob/${name}`,
    };
  }

  // Helper to create a clean test app
  function createTestApplication(
    category: 'UOM_MAM' | 'TRUYEN_LUA' | 'SANG_TAO' = 'UOM_MAM',
    nomineeType: 'INDIVIDUAL' | 'COLLECTIVE' = 'COLLECTIVE'
  ): WhiteBirdApplication {
    hydrateWhiteBirdStore();
    return createWhiteBirdApplication({
      category,
      nomineeType,
      nomineeName: nomineeType === 'COLLECTIVE' ? 'CLB Sinh viên Nghiên cứu Khoa học DUT' : 'Nguyễn Văn A',
      nominationTitle: 'Mô hình Số hóa Sổ tay Sinh viên 5 tốt & Ngân hàng Minh chứng trực tuyến',
      studentId: '102220084',
      institutionId: 'DUT',
      institutionName: 'Trường Đại học Bách khoa – ĐHĐN',
      schoolReviewUnitId: 'unit-dut',
      schoolReviewUnitName: 'Hội Sinh viên ĐH Bách khoa',
      facultyName: 'Khoa Công nghệ Thông tin',
      className: '22T_DT1',
      academicYear: '2025–2026',
      contactPhone: '0905123456',
      preparedByUserId: 'usr-test-1',
      preparedByUserName: 'Nguyễn Văn A',
      preparedByUserEmail: 'nguyenvana@dut.udn.vn',
    });
  }

  it('1. WB01 + WB02 hoàn thiện, WB03 trống → canSubmit = true, không bị WB03 chặn nộp', () => {
    const app = createTestApplication('UOM_MAM', 'COLLECTIVE');

    // Fill WB01
    updateWhiteBirdWB01(app.id, {
      nominatingUnitName: 'Ban Thư ký Hội Sinh viên Trường ĐH Bách khoa',
      endorsementSummary: 'Mô hình xuất sắc được Hội Sinh viên trường đánh giá cao',
    });
    addWhiteBirdEvidence(app.id, 'WB01', mockEv('wb01-test-file-1', 'Van_ban_gioi_thieu.pdf'));

    // Fill WB02
    updateWhiteBirdWB02(app.id, {
      reportTitle: 'Mô hình Số hóa Sổ tay Sinh viên 5 tốt',
      implementationPeriod: '10/2024 – 05/2025',
      contextAndObjectives: 'Xuất phát từ nhu cầu quản lý minh chứng trực quan của sinh viên',
      solutionAndExecution: 'Phát triển hệ thống web app hỗ trợ tự động tính điểm tiêu chí',
      impactAndResults: 'Hơn 5000 sinh viên tại ĐH Bách khoa đã sử dụng thành công',
      scalabilityAndSpread: 'Có khả năng áp dụng cho toàn bộ các trường thành viên ĐHĐN',
      exemplaryNature: 'Là mô hình tiên phong chuyển đổi số trong phong trào sinh viên',
      leadRepresentative: 'Nguyễn Văn A (MSSV 102220084, Trưởng nhóm)',
      leadUnit: 'Khoa Công nghệ Thông tin, Trường ĐH Bách khoa',
      leadPhone: '0905123456',
      leadEmail: 'nguyenvana@dut.udn.vn',
      presentationLink: 'https://youtube.com/watch?v=demo',
      coAuthorsOrTeamMembers: 'Trần Thị B – Kỹ thuật\nLê Văn C – Thiết kế',
      commitmentConfirmed: true,
    });
    addWhiteBirdEvidence(app.id, 'WB02', mockEv('wb02-test-file-1', 'Bao_cao_thuyet_minh.pdf'));

    // WB03 is kept empty!
    const updated = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    const readiness = validateWhiteBirdReadiness(updated);

    assert.strictEqual(readiness.wb01Ready, true, 'WB01 should be ready');
    assert.strictEqual(readiness.wb02Ready, true, 'WB02 should be ready');
    assert.strictEqual(readiness.isWb03Optional, true, 'WB03 must be optional for UOM_MAM');
    assert.strictEqual(readiness.totalRequired, 2, 'Total required must be 2 for UOM_MAM');
    assert.strictEqual(readiness.readyCount, 2, 'Ready count must be 2/2');
    assert.strictEqual(readiness.canSubmit, true, 'canSubmit must be true even with empty WB03');
    assert.strictEqual(readiness.missingReasons.length, 0, 'No missing reasons when WB01 & WB02 are ready');

    // Submit should succeed
    const submitRes = submitWhiteBirdApplication(app.id);
    assert.strictEqual(submitRes.success, true, 'Submission must succeed');
    assert.strictEqual(submitRes.application?.status, 'school_review');
    assert.strictEqual(submitRes.application?.schoolReview?.status, 'pending');
    assert.strictEqual(submitRes.application?.schoolReview?.unitId, 'unit-udn');
  });

  it('2. WB01 + WB02 hoàn thiện, WB03 có tệp → trạng thái hợp lệ, readyCount vẫn là 2/2', () => {
    const app = createTestApplication('UOM_MAM', 'COLLECTIVE');
    updateWhiteBirdWB01(app.id, {
      nominatingUnitName: 'Ban Thư ký Hội Sinh viên Trường ĐH Bách khoa',
      endorsementSummary: 'Mô hình xuất sắc được đánh giá cao',
    });
    addWhiteBirdEvidence(app.id, 'WB01', mockEv('f-wb01', 'VB_De_Nghi.pdf'));

    updateWhiteBirdWB02(app.id, {
      reportTitle: 'Mô hình Đổi mới Sáng tạo',
      implementationPeriod: '2024–2025',
      solutionAndExecution: 'Phương pháp triển khai mới',
      impactAndResults: 'Hiệu quả cao trong toàn trường',
      commitmentConfirmed: true,
    });
    addWhiteBirdEvidence(app.id, 'WB02', mockEv('f-wb02', 'BC_Thuyet_Minh.pdf'));

    // Add WB03 illustration file and description
    updateWhiteBirdWB03(app.id, {
      awardOrRecognitionSummary: 'Hình ảnh hoạt động tập huấn chuyển đổi số',
      mediaAndProductLinks: 'https://youtube.com/watch?v=demo',
    });
    addWhiteBirdEvidence(app.id, 'WB03', mockEv('f-wb03', 'Hinh_anh_hoat_dong.jpg', 'jpg'));

    const updated = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    const readiness = validateWhiteBirdReadiness(updated);

    assert.strictEqual(readiness.canSubmit, true);
    assert.strictEqual(readiness.totalRequired, 2);
    assert.strictEqual(readiness.readyCount, 2);
    assert.strictEqual(readiness.wb03HasData, true, 'wb03HasData must be true when files/text present');
    assert.strictEqual(readiness.wb03Ready, true);

    const submitRes = submitWhiteBirdApplication(app.id);
    assert.strictEqual(submitRes.success, true);
  });

  it('3. Thêm rồi xóa tệp WB03 → tiến độ bắt buộc không thay đổi (vẫn 2/2)', () => {
    const app = createTestApplication('UOM_MAM', 'COLLECTIVE');
    updateWhiteBirdWB01(app.id, {
      nominatingUnitName: 'Ban Thư ký Hội Sinh viên Trường',
      endorsementSummary: 'Tốt',
    });
    addWhiteBirdEvidence(app.id, 'WB01', mockEv('f1', 'vb.pdf'));

    updateWhiteBirdWB02(app.id, {
      reportTitle: 'Mô hình A',
      implementationPeriod: '2024-2025',
      solutionAndExecution: 'Giải pháp tốt',
      impactAndResults: 'Hiệu quả cao',
      commitmentConfirmed: true,
    });
    addWhiteBirdEvidence(app.id, 'WB02', mockEv('f2', 'bc.pdf'));

    // Add WB03 file
    addWhiteBirdEvidence(app.id, 'WB03', mockEv('f3', 'demo.png', 'png'));
    let ready = validateWhiteBirdReadiness(getAllWhiteBirdApplications().find((a) => a.id === app.id)!);
    assert.strictEqual(ready.readyCount, 2);
    assert.strictEqual(ready.totalRequired, 2);
    assert.strictEqual(ready.canSubmit, true);

    // Remove WB03 file
    removeWhiteBirdEvidence(app.id, 'WB03', 'f3');
    ready = validateWhiteBirdReadiness(getAllWhiteBirdApplications().find((a) => a.id === app.id)!);
    assert.strictEqual(ready.readyCount, 2, 'Ready count remains 2 after removing optional file');
    assert.strictEqual(ready.totalRequired, 2);
    assert.strictEqual(ready.canSubmit, true, 'canSubmit remains true after removing optional file');
  });

  it('4. WB01 hoặc WB02 chưa hoàn thiện → canSubmit = false, khóa nộp đúng quy tắc', () => {
    const app = createTestApplication('UOM_MAM', 'COLLECTIVE');

    // Only WB01 filled
    updateWhiteBirdWB01(app.id, {
      nominatingUnitName: 'Ban Thư ký Hội Sinh viên Trường',
      endorsementSummary: 'Tốt',
    });
    addWhiteBirdEvidence(app.id, 'WB01', mockEv('f1', 'vb.pdf'));

    const ready1 = validateWhiteBirdReadiness(getAllWhiteBirdApplications().find((a) => a.id === app.id)!);
    assert.strictEqual(ready1.readyCount, 1);
    assert.strictEqual(ready1.totalRequired, 2);
    assert.strictEqual(ready1.canSubmit, false);
    assert.ok(ready1.missingReasons.some((r) => r.includes('WB02')));

    const submitRes = submitWhiteBirdApplication(app.id);
    assert.strictEqual(submitRes.success, false);
    assert.ok(submitRes.error?.includes('WB02'));
  });

  it('5. Dữ liệu WB03 đã nhập từ trước (highestAwardLevel, decisionNumbers) vẫn đọc được', () => {
    const app = createTestApplication('UOM_MAM', 'COLLECTIVE');
    updateWhiteBirdWB03(app.id, {
      highestAwardLevel: 'Giải Ba cấp ĐHĐN',
      decisionNumbersAndDates: 'QĐ 123/QĐ-ĐHĐN ngày 12/03/2025',
      awardOrRecognitionSummary: 'Ảnh chụp lễ trao giải',
      mediaAndProductLinks: 'https://danang.vn/award',
    });

    const updated = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    assert.strictEqual(updated.requirements.wb03.highestAwardLevel, 'Giải Ba cấp ĐHĐN');
    assert.strictEqual(updated.requirements.wb03.decisionNumbersAndDates, 'QĐ 123/QĐ-ĐHĐN ngày 12/03/2025');
    assert.strictEqual(updated.requirements.wb03.awardOrRecognitionSummary, 'Ảnh chụp lễ trao giải');
    assert.strictEqual(updated.requirements.wb03.mediaAndProductLinks, 'https://danang.vn/award');
  });

  it('6. Auto-save WB03 và WB02 hoạt động bảo toàn toàn bộ trường mới (bao gồm thông tin Người đại diện)', () => {
    const app = createTestApplication('UOM_MAM', 'COLLECTIVE');
    updateWhiteBirdWB02(app.id, {
      scalabilityAndSpread: 'Có thể áp dụng cho 5 trường thành viên',
      exemplaryNature: 'Được tuyên dương là sáng kiến tiêu biểu cấp cơ sở',
      leadRepresentative: 'Nguyễn Văn A – Trưởng ban điều hành',
      leadUnit: 'Lớp 22T_DT1, Khoa CNTT, Trường ĐH Bách khoa',
      leadPhone: '0905999888',
      leadEmail: 'lead@dut.udn.vn',
      presentationLink: 'https://canva.com/design/demo',
      coAuthorsOrTeamMembers: 'Nguyễn Văn A – Trưởng nhóm\nTrần Văn B – Lập trình',
    });

    const updated = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    assert.strictEqual(updated.requirements.wb02.scalabilityAndSpread, 'Có thể áp dụng cho 5 trường thành viên');
    assert.strictEqual(updated.requirements.wb02.exemplaryNature, 'Được tuyên dương là sáng kiến tiêu biểu cấp cơ sở');
    assert.strictEqual(updated.requirements.wb02.leadRepresentative, 'Nguyễn Văn A – Trưởng ban điều hành');
    assert.strictEqual(updated.requirements.wb02.leadUnit, 'Lớp 22T_DT1, Khoa CNTT, Trường ĐH Bách khoa');
    assert.strictEqual(updated.requirements.wb02.leadPhone, '0905999888');
    assert.strictEqual(updated.requirements.wb02.leadEmail, 'lead@dut.udn.vn');
    assert.strictEqual(updated.requirements.wb02.presentationLink, 'https://canva.com/design/demo');
    assert.strictEqual(updated.requirements.wb02.coAuthorsOrTeamMembers, 'Nguyễn Văn A – Trưởng nhóm\nTrần Văn B – Lập trình');
  });

  it('7. Kho minh chứng cập nhật đúng tổng số lượng tệp của cả 3 mục', () => {
    const app = createTestApplication('UOM_MAM', 'COLLECTIVE');
    addWhiteBirdEvidence(app.id, 'WB01', mockEv('f1', 'vb.pdf'));
    addWhiteBirdEvidence(app.id, 'WB02', mockEv('f2', 'bc.pdf'));
    addWhiteBirdEvidence(app.id, 'WB03', mockEv('f3', 'img.png', 'png'));

    const updated = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    const totalFiles =
      updated.requirements.wb01.evidenceFiles.length +
      updated.requirements.wb02.evidenceFiles.length +
      updated.requirements.wb03.evidenceFiles.length;
    assert.strictEqual(totalFiles, 3);
  });

  it('8. Không ảnh hưởng WB03 của Cánh chim truyền lửa (TRUYEN_LUA) — WB03 vẫn bắt buộc (3/3)', () => {
    const app = createTestApplication('TRUYEN_LUA', 'INDIVIDUAL');
    updateWhiteBirdWB01(app.id, {
      nominatingUnitName: 'BCH Liên chi Hội',
      endorsementSummary: 'Ủy viên gương mẫu',
    });
    addWhiteBirdEvidence(app.id, 'WB01', mockEv('tl-1', 'vb.pdf'));

    updateWhiteBirdWB02(app.id, {
      reportTitle: 'Báo cáo thành tích cá nhân xuất sắc nhiều năm liền',
      implementationPeriod: '2023–2026',
      solutionAndExecution: 'Đóng góp tích cực vào công tác Hội',
      impactAndResults: 'Được tặng nhiều bằng khen',
      commitmentConfirmed: true,
    });
    addWhiteBirdEvidence(app.id, 'WB02', mockEv('tl-2', 'bc.pdf'));

    // Leave WB03 empty
    const updated = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    const readiness = validateWhiteBirdReadiness(updated);

    assert.strictEqual(readiness.isWb03Optional, false, 'WB03 must NOT be optional for TRUYEN_LUA');
    assert.strictEqual(readiness.totalRequired, 3, 'Total required must be 3 for TRUYEN_LUA');
    assert.strictEqual(readiness.readyCount, 2, 'Ready count is 2/3 when WB03 is empty');
    assert.strictEqual(readiness.canSubmit, false, 'canSubmit must be false for TRUYEN_LUA when WB03 is empty');
    assert.ok(readiness.missingReasons.some((r) => r.includes('WB03')));

    // Once WB03 is filled with summary and file
    updateWhiteBirdWB03(app.id, {
      awardOrRecognitionSummary: 'Bằng khen Trung ương Hội Sinh viên Việt Nam năm 2024, 2025',
    });
    addWhiteBirdEvidence(app.id, 'WB03', mockEv('tl-3', 'bang_khen.pdf'));

    const updatedReady = validateWhiteBirdReadiness(getAllWhiteBirdApplications().find((a) => a.id === app.id)!);
    assert.strictEqual(updatedReady.readyCount, 3, 'Ready count is 3/3');
    assert.strictEqual(updatedReady.canSubmit, true, 'canSubmit is true');
  });

  it('9. Không ảnh hưởng WB03 của Cánh chim sáng tạo (SANG_TAO) — WB03 vẫn bắt buộc (3/3)', () => {
    const app = createTestApplication('SANG_TAO', 'INDIVIDUAL');
    updateWhiteBirdWB01(app.id, {
      nominatingUnitName: 'Đơn vị giới thiệu',
      endorsementSummary: 'Đề tài xuất sắc',
    });
    addWhiteBirdEvidence(app.id, 'WB01', mockEv('st-1', 'vb.pdf'));

    updateWhiteBirdWB02(app.id, {
      reportTitle: 'Dự án khởi nghiệp công nghệ AI',
      implementationPeriod: '2025',
      solutionAndExecution: 'Mô hình AI mới',
      impactAndResults: 'Ứng dụng vào 10 doanh nghiệp',
      commitmentConfirmed: true,
    });
    addWhiteBirdEvidence(app.id, 'WB02', mockEv('st-2', 'bc.pdf'));

    // Leave WB03 empty
    const updated = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    const readiness = validateWhiteBirdReadiness(updated);

    assert.strictEqual(readiness.isWb03Optional, false, 'WB03 must NOT be optional for SANG_TAO');
    assert.strictEqual(readiness.totalRequired, 3, 'Total required must be 3 for SANG_TAO');
    assert.strictEqual(readiness.canSubmit, false, 'canSubmit must be false for SANG_TAO when WB03 is empty');
  });

  it('10. Đồng bộ backend: Hồ sơ Cánh chim ươm mầm nộp thành công đồng bộ nguyên vẹn lên store & backend sync', () => {
    const app = createTestApplication('UOM_MAM', 'COLLECTIVE');
    updateWhiteBirdWB01(app.id, {
      nominatingUnitName: 'Hội Sinh viên ĐHĐN',
      endorsementSummary: 'Xuất sắc',
    });
    addWhiteBirdEvidence(app.id, 'WB01', mockEv('b-wb01', 'vb.pdf'));

    updateWhiteBirdWB02(app.id, {
      reportTitle: 'Mô hình X',
      implementationPeriod: '2024-2025',
      solutionAndExecution: 'Giải pháp X',
      impactAndResults: 'Hiệu quả X',
      commitmentConfirmed: true,
    });
    addWhiteBirdEvidence(app.id, 'WB02', mockEv('b-wb02', 'bc.pdf'));

    // WB03 is empty
    const res = submitWhiteBirdApplication(app.id);
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.application?.status, 'school_review');
    assert.strictEqual(res.application?.submittedAt !== undefined, true);

    const fromStore = getAllWhiteBirdApplications().find((a) => a.id === app.id);
    assert.strictEqual(fromStore?.status, 'school_review');
    assert.strictEqual(fromStore?.requirements.wb03.evidenceFiles.length, 0);
  });

  it('11. Cánh chim sáng tạo (SANG_TAO) Cá nhân: Hoàn thiện đủ WB01, WB02, WB03 → canSubmit = true, readyCount = 3/3, nộp thành công', () => {
    const app = createTestApplication('SANG_TAO', 'INDIVIDUAL');

    // WB01
    updateWhiteBirdWB01(app.id, {
      nominatingUnitName: 'Ban Thư ký Hội Sinh viên Trường ĐH Bách khoa',
      endorsementSummary: 'Đề tài xuất sắc đạt giải cao trong nghiên cứu khoa học',
      nominatingDocumentNumber: '12/TTr-HSV',
    });
    addWhiteBirdEvidence(app.id, 'WB01', mockEv('st-ind-wb01', 'Van_ban_de_nghi_ST.pdf'));

    // WB02
    updateWhiteBirdWB02(app.id, {
      reportTitle: 'Nghiên cứu ứng dụng công nghệ Edge AI trong giám sát giao thông đô thị',
      implementationPeriod: '09/2024 – 05/2026',
      contextAndObjectives: 'Giải quyết bài toán ùn tắc và giám sát phương tiện theo thời gian thực',
      solutionAndExecution: 'Phát triển mô hình nhận diện AI tối ưu chạy trên phần cứng nhúng',
      impactAndResults: 'Thử nghiệm đạt độ chính xác 96%, giảm độ trễ xử lý 40%',
      leadRepresentative: 'Nguyễn Văn A',
      leadUnit: 'Khoa CNTT – Trường ĐH Bách khoa',
      leadPhone: '0905123456',
      leadEmail: 'nguyenvana@dut.udn.vn',
      presentationLink: 'https://youtube.com/watch?v=demo-st',
      commitmentConfirmed: true,
    });
    addWhiteBirdEvidence(app.id, 'WB02', mockEv('st-ind-wb02', 'Bao_cao_thuyet_minh_ST.pdf'));

    // WB03
    updateWhiteBirdWB03(app.id, {
      highestAwardLevel: 'Cấp Đại học Đà Nẵng',
      decisionNumbersAndDates: 'QĐ số 412/QĐ-ĐHĐN ngày 19/05/2026',
      awardOrRecognitionSummary: 'Giải Nhất Cuộc thi Sinh viên Nghiên cứu Khoa học cấp Đại học Đà Nẵng năm học 2025–2026',
      mediaAndProductLinks: 'https://udn.vn/tin-tuc/trao-giai-nckh-2026',
      practicalApplicationNote: 'Đã chuyển giao thử nghiệm tại Trung tâm Điều hành giao thông thông minh',
    });
    addWhiteBirdEvidence(app.id, 'WB03', mockEv('st-ind-wb03', 'Quyet_dinh_khen_thuong_NCKH_DHDN.pdf'));

    const updated = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    const readiness = validateWhiteBirdReadiness(updated);

    assert.strictEqual(readiness.wb01Ready, true);
    assert.strictEqual(readiness.wb02Ready, true);
    assert.strictEqual(readiness.wb03Ready, true);
    assert.strictEqual(readiness.isWb03Optional, false);
    assert.strictEqual(readiness.readyCount, 3);
    assert.strictEqual(readiness.totalRequired, 3);
    assert.strictEqual(readiness.canSubmit, true);

    const submitRes = submitWhiteBirdApplication(app.id);
    assert.strictEqual(submitRes.success, true);
    assert.strictEqual(submitRes.application?.status, 'school_review');
  });

  it('12. Cánh chim sáng tạo (SANG_TAO) Tập thể: Kê khai đầy đủ người chịu trách nhiệm chính, danh sách thành viên nhóm, cam kết bản quyền & minh chứng giải thưởng → lưu trữ đầy đủ, canSubmit = true', () => {
    const app = createTestApplication('SANG_TAO', 'COLLECTIVE');

    updateWhiteBirdWB01(app.id, {
      nominatingUnitName: 'Ban Chấp hành Liên chi Hội Khoa Điện tử Viễn thông',
      endorsementSummary: 'Dự án khởi nghiệp đổi mới sáng tạo xuất sắc',
    });
    addWhiteBirdEvidence(app.id, 'WB01', mockEv('st-col-wb01', 'Van_ban_LCH.pdf'));

    const teamList =
      '1. Nguyễn Văn A – MSSV 102220084 – Trưởng nhóm / Nghiên cứu chính\n2. Trần Thị B – MSSV 102220085 – Kỹ sư phần cứng IoT\n3. Lê Văn C – MSSV 102220086 – Phát triển ứng dụng Web/Mobile';

    updateWhiteBirdWB02(app.id, {
      reportTitle: 'Dự án Khởi nghiệp Thiết bị cảnh báo ngập lụt đô thị thông minh SmartFlood',
      implementationPeriod: 'Năm học 2025–2026',
      contextAndObjectives: 'Ứng phó tình trạng ngập lụt cục bộ tại khu vực đô thị Đà Nẵng',
      solutionAndExecution: 'Hệ thống cảm biến đo mức nước siêu âm kết nối truyền thông LoRaWAN',
      impactAndResults: 'Triển khai thử nghiệm 15 điểm đo tại quận Liên Chiểu, cảnh báo tin cậy cho 10.000 hộ dân',
      leadRepresentative: 'Nguyễn Văn A (Trưởng nhóm sáng lập)',
      leadUnit: 'Khoa Điện tử Viễn thông, Trường ĐH Bách khoa',
      leadPhone: '0905123456',
      leadEmail: 'nguyenvana@dut.udn.vn',
      coAuthorsOrTeamMembers: teamList,
      commitmentConfirmed: true,
    });
    addWhiteBirdEvidence(app.id, 'WB02', mockEv('st-col-wb02', 'Thuyet_minh_du_an_SmartFlood.pdf'));

    updateWhiteBirdWB03(app.id, {
      highestAwardLevel: 'Cấp Thành phố',
      decisionNumbersAndDates: 'QĐ số 89/QĐ-UBND ngày 28/04/2026',
      awardOrRecognitionSummary: 'Giải Nhì Cuộc thi Khởi nghiệp Đổi mới sáng tạo thành phố Đà Nẵng Festival Startup 2026',
    });
    addWhiteBirdEvidence(app.id, 'WB03', mockEv('st-col-wb03', 'Giay_chung_nhan_giai_thuong_startup.pdf'));

    const updated = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    const readiness = validateWhiteBirdReadiness(updated);

    assert.strictEqual(readiness.canSubmit, true);
    assert.strictEqual(readiness.readyCount, 3);
    assert.strictEqual(readiness.totalRequired, 3);
    assert.strictEqual(updated.requirements.wb02.coAuthorsOrTeamMembers, teamList);
    assert.strictEqual(updated.requirements.wb02.leadRepresentative, 'Nguyễn Văn A (Trưởng nhóm sáng lập)');
  });

  it('13. Kiểm tra tính nhất quán điều kiện nộp hồ sơ của cả 3 hạng mục: Ươm mầm (2/2), Truyền lửa (3/3), Sáng tạo (3/3)', () => {
    // 1. UOM_MAM: totalRequired = 2
    const uomMam = createTestApplication('UOM_MAM', 'COLLECTIVE');
    const uomMamReady = validateWhiteBirdReadiness(uomMam);
    assert.strictEqual(uomMamReady.isWb03Optional, true);
    assert.strictEqual(uomMamReady.totalRequired, 2);

    // 2. TRUYEN_LUA: totalRequired = 3, only INDIVIDUAL
    const truyenLua = createTestApplication('TRUYEN_LUA', 'INDIVIDUAL');
    assert.strictEqual(truyenLua.nomineeType, 'INDIVIDUAL');
    const truyenLuaReady = validateWhiteBirdReadiness(truyenLua);
    assert.strictEqual(truyenLuaReady.isWb03Optional, false);
    assert.strictEqual(truyenLuaReady.totalRequired, 3);

    // 3. SANG_TAO: totalRequired = 3, INDIVIDUAL or COLLECTIVE
    const sangTaoInd = createTestApplication('SANG_TAO', 'INDIVIDUAL');
    const sangTaoCol = createTestApplication('SANG_TAO', 'COLLECTIVE');
    assert.strictEqual(sangTaoInd.nomineeType, 'INDIVIDUAL');
    assert.strictEqual(sangTaoCol.nomineeType, 'COLLECTIVE');
    assert.strictEqual(validateWhiteBirdReadiness(sangTaoInd).totalRequired, 3);
    assert.strictEqual(validateWhiteBirdReadiness(sangTaoCol).totalRequired, 3);
  });

  it('14. URL Validation: isValidOptionalHttpUrl cho phép để trống, chấp nhận http/https hợp lệ, từ chối văn bản thô', () => {
    assert.strictEqual(isValidOptionalHttpUrl(''), true, 'Empty string is valid optional URL');
    assert.strictEqual(isValidOptionalHttpUrl('   '), true, 'Whitespace string is valid optional URL');
    assert.strictEqual(isValidOptionalHttpUrl(undefined), true, 'undefined is valid optional URL');
    assert.strictEqual(isValidOptionalHttpUrl(null), true, 'null is valid optional URL');
    assert.strictEqual(isValidOptionalHttpUrl('https://udn.vn/nckh'), true, 'HTTPS URL is valid');
    assert.strictEqual(isValidOptionalHttpUrl('http://startup.vn/demo'), true, 'HTTP URL is valid');
    assert.strictEqual(isValidOptionalHttpUrl('https://drive.google.com/file/d/123/view'), true, 'Google Drive URL is valid');

    // Invalid non-URL strings
    assert.strictEqual(isValidOptionalHttpUrl('không có link'), false, 'Plain text is rejected');
    assert.strictEqual(isValidOptionalHttpUrl('udn.vn/demo'), false, 'Missing protocol is rejected');
    assert.strictEqual(isValidOptionalHttpUrl('ftp://ftp.example.com'), false, 'FTP protocol is rejected');
    assert.strictEqual(isValidOptionalHttpUrl('file:///C:/test.pdf'), false, 'File protocol is rejected');
  });

  it('15. Cánh chim sáng tạo: Ô liên kết WB03 có văn bản sai định dạng URL sẽ bị chặn nộp; khi sửa đúng URL hoặc xóa trống thì nộp thành công', () => {
    const app = createTestApplication('SANG_TAO', 'INDIVIDUAL');

    updateWhiteBirdWB01(app.id, {
      nominatingUnitName: 'Ban Thư ký Hội Sinh viên Trường ĐH Sư phạm Kỹ thuật',
      endorsementSummary: 'Đề tài xuất sắc',
    });
    addWhiteBirdEvidence(app.id, 'WB01', mockEv('st15-wb01', 'Van_ban_gioi_thieu.pdf'));

    updateWhiteBirdWB02(app.id, {
      reportTitle: 'Hệ thống cảm biến đo nồng độ bụi mịn PM2.5 sử dụng năng lượng mặt trời',
      implementationPeriod: 'Năm học 2025–2026',
      contextAndObjectives: 'Ô nhiễm không khí tại các khu công nghiệp',
      solutionAndExecution: 'Thiết kế node cảm biến IoT năng lượng mặt trời',
      impactAndResults: 'Cung cấp dữ liệu quan trắc liên tục cho thành phố',
      commitmentConfirmed: true,
    });
    addWhiteBirdEvidence(app.id, 'WB02', mockEv('st15-wb02', 'Bao_cao_thuyet_minh.pdf'));

    // Set WB03 with invalid URL (regular plain text)
    updateWhiteBirdWB03(app.id, {
      highestAwardLevel: 'Cấp Toàn quốc / Trung ương',
      awardOrRecognitionSummary: 'Giải Ba Cuộc thi Ý tưởng Khởi nghiệp Sáng tạo Sinh viên Toàn quốc năm 2025',
      mediaAndProductLinks: 'Bài viết đăng trên báo Giáo dục và Thời đại', // Invalid text, not URL!
    });
    addWhiteBirdEvidence(app.id, 'WB03', mockEv('st15-wb03', 'Chung_nhan_giai_ba.pdf'));

    let updated = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    let readiness = validateWhiteBirdReadiness(updated);

    assert.strictEqual(readiness.wb03Ready, false, 'WB03 must be not ready due to invalid URL');
    assert.strictEqual(readiness.canSubmit, false, 'Cannot submit when URL format is invalid');
    assert.ok(
      readiness.missingReasons.some((r) => r.includes('định dạng URL')),
      'Must contain missing reason about invalid URL format'
    );

    // Now fix: clear the optional URL field (empty string)
    updateWhiteBirdWB03(app.id, {
      mediaAndProductLinks: '',
    });
    updated = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    readiness = validateWhiteBirdReadiness(updated);

    assert.strictEqual(readiness.wb03Ready, true, 'WB03 must be ready when optional URL is empty');
    assert.strictEqual(readiness.canSubmit, true, 'Can submit when optional URL is empty');

    // Or set a valid HTTPS URL
    updateWhiteBirdWB03(app.id, {
      mediaAndProductLinks: 'https://giaoducthoidai.vn/trao-giai-khoi-nghiep-sinh-vien-2025',
    });
    updated = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    readiness = validateWhiteBirdReadiness(updated);

    assert.strictEqual(readiness.wb03Ready, true, 'WB03 must be ready with valid URL');
    assert.strictEqual(readiness.canSubmit, true, 'Can submit with valid URL');
    assert.strictEqual(readiness.readyCount, 3);

    const submitRes = submitWhiteBirdApplication(app.id);
    assert.strictEqual(submitRes.success, true);
  });

  it('16. Cánh chim sáng tạo Tập thể: Danh sách thành viên nhóm coAuthorsOrTeamMembers là thông tin hỗ trợ, không bắt buộc chặn nộp nếu để trống', () => {
    const app = createTestApplication('SANG_TAO', 'COLLECTIVE');

    updateWhiteBirdWB01(app.id, {
      nominatingUnitName: 'Ban Thư ký Hội Sinh viên Trường ĐH Bách khoa',
      endorsementSummary: 'Đề tài sáng tạo xuất sắc',
    });
    addWhiteBirdEvidence(app.id, 'WB01', mockEv('st16-wb01', 'Van_ban_gioi_thieu.pdf'));

    // WB02 without coAuthorsOrTeamMembers (left blank)
    updateWhiteBirdWB02(app.id, {
      reportTitle: 'Dự án Nền tảng học tập số thông minh cho học sinh miền núi',
      implementationPeriod: 'Năm học 2025–2026',
      contextAndObjectives: 'Bối cảnh chuyển đổi số giáo dục vùng khó khăn',
      solutionAndExecution: 'Phát triển nền tảng học ngoại tuyến trên Raspberry Pi',
      impactAndResults: 'Triển khai tại 12 điểm trường',
      leadRepresentative: 'Nguyễn Văn A (Trưởng nhóm)',
      coAuthorsOrTeamMembers: '', // Left blank!
      commitmentConfirmed: true,
    });
    addWhiteBirdEvidence(app.id, 'WB02', mockEv('st16-wb02', 'Bao_cao_thuyet_minh.pdf'));

    updateWhiteBirdWB03(app.id, {
      highestAwardLevel: 'Cấp Bộ / Ngành',
      awardOrRecognitionSummary: 'Giải Nhất Cuộc thi Khoa học Kỹ thuật cấp Bộ',
    });
    addWhiteBirdEvidence(app.id, 'WB03', mockEv('st16-wb03', 'Giay_khen_bo.pdf'));

    const updated = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    const readiness = validateWhiteBirdReadiness(updated);

    assert.strictEqual(readiness.wb02Ready, true, 'WB02 should be ready even if team members list is empty');
    assert.strictEqual(readiness.canSubmit, true, 'Collective dossier can submit without mandatory team members list');
  });

  it('17. Cánh chim truyền lửa: calculateOfficerServiceMonths ghép khoảng công tác chính xác, không tính trùng lặp (Điểm c khoản 4.2 Điều 4)', () => {
    // Term 1: 09/2023 - 06/2025 (22 months)
    // Term 2: 01/2024 - 12/2024 (12 months, completely inside Term 1)
    const overlappingTerms: WhiteBirdOfficerTerm[] = [
      {
        id: 'term-1',
        position: 'Chi hội trưởng',
        unit: 'Chi hội 21TCLC_DT1',
        unitType: 'WITH_HOI',
        startMonthYear: '09/2023',
        endMonthYear: '06/2025',
      },
      {
        id: 'term-2',
        position: 'Ủy viên Ban Chấp hành Liên chi Hội',
        unit: 'Liên chi Hội Khoa CNTT',
        unitType: 'WITH_HOI',
        startMonthYear: '01/2024',
        endMonthYear: '12/2024',
      },
    ];

    const result = calculateOfficerServiceMonths(overlappingTerms);
    assert.strictEqual(result.mergedIntervalsCount, 1, 'Overlapping terms must merge into 1 single interval');
    assert.strictEqual(result.totalMonths, 22, 'Must be 22 months, NOT 34 months (no double counting)');
    assert.strictEqual(result.meetsTwoYearsRequirement, false, '22 months < 24 months, not yet 2 years');
    assert.ok(result.recommendation?.includes('24 tháng'), 'Must provide recommendation for >= 24 months');

    // Now add Term 3: 07/2025 - 10/2025 (4 additional months)
    const extendedTerms: WhiteBirdOfficerTerm[] = [
      ...overlappingTerms,
      {
        id: 'term-3',
        position: 'Phó Chủ nhiệm CLB',
        unit: 'CLB Tin học',
        unitType: 'WITH_HOI',
        startMonthYear: '07/2025',
        endMonthYear: '10/2025',
      },
    ];

    const extendedResult = calculateOfficerServiceMonths(extendedTerms);
    assert.strictEqual(extendedResult.totalMonths, 26, '22 + 4 = 26 months');
    assert.strictEqual(extendedResult.meetsTwoYearsRequirement, true, '26 months >= 24 months -> meets 2 years requirement');
    assert.strictEqual(extendedResult.recommendation, undefined, 'No missing recommendation when requirement is met');
  });

  it('18. Cánh chim truyền lửa: checkConsecutiveAnnualAchievements kiểm tra đúng tính liên tục trong 2 năm học', () => {
    // 2 consecutive years: 2023–2024 and 2024–2025
    const consecutiveAchievements: WhiteBirdAnnualAchievement[] = [
      {
        id: 'ach-1',
        academicYear: '2023–2024',
        roleOrPosition: 'Chi hội trưởng',
        achievementSummary: 'Hoàn thành xuất sắc nhiệm vụ công tác Hội cấp trường',
        awardLevel: 'TRUONG',
      },
      {
        id: 'ach-2',
        academicYear: '2024–2025',
        roleOrPosition: 'UV BCH Liên chi Hội',
        achievementSummary: 'Được tặng Giấy khen Hội Sinh viên Đại học Đà Nẵng',
        awardLevel: 'DHDN',
      },
    ];

    const resultConsecutive = checkConsecutiveAnnualAchievements(consecutiveAchievements);
    assert.strictEqual(resultConsecutive.hasTwoConsecutiveYears, true, '2023–2024 and 2024–2025 are consecutive');
    assert.ok(resultConsecutive.consecutiveYears !== null);
    assert.strictEqual(resultConsecutive.consecutiveYears[0], '2023–2024');
    assert.strictEqual(resultConsecutive.consecutiveYears[1], '2024–2025');

    // Non-consecutive years: 2022–2023 and 2024–2025 (gap in 2023-2024)
    const gapAchievements: WhiteBirdAnnualAchievement[] = [
      {
        id: 'ach-gap-1',
        academicYear: '2022–2023',
        roleOrPosition: 'Chi hội trưởng',
        achievementSummary: 'Khen thưởng cấp trường',
        awardLevel: 'TRUONG',
      },
      {
        id: 'ach-gap-2',
        academicYear: '2024–2025',
        roleOrPosition: 'UV BCH LCH',
        achievementSummary: 'Khen thưởng cấp ĐHĐN',
        awardLevel: 'DHDN',
      },
    ];

    const resultGap = checkConsecutiveAnnualAchievements(gapAchievements);
    assert.strictEqual(resultGap.hasTwoConsecutiveYears, false, '2022–2023 and 2024–2025 are NOT consecutive');
    assert.ok(resultGap.explanation.includes('tính liên tục'));
  });

  it('19. Cánh chim truyền lửa: evaluateTruyenLuaPosition kiểm tra đúng chức vụ tối thiểu theo loại hình đơn vị', () => {
    // Đơn vị có Hội: Chi hội trưởng trở lên -> hợp lệ
    const termsWithHoi: WhiteBirdOfficerTerm[] = [
      {
        id: 'term-hoi',
        position: 'Chi hội trưởng Chi hội 21TCLC_DT1',
        unit: 'Khoa CNTT',
        unitType: 'WITH_HOI',
        startMonthYear: '09/2023',
        endMonthYear: '06/2025',
      },
    ];
    const evalHoi = evaluateTruyenLuaPosition(termsWithHoi);
    assert.strictEqual(evalHoi.hasEligiblePosition, true, 'Chi hội trưởng is eligible for WITH_HOI');

    // Đơn vị không có Hội: Bí thư Chi đoàn trở lên -> hợp lệ
    const termsWithoutHoi: WhiteBirdOfficerTerm[] = [
      {
        id: 'term-doan',
        position: 'Bí thư Chi đoàn K45',
        unit: 'Phân hiệu Kon Tum',
        unitType: 'WITHOUT_HOI',
        startMonthYear: '09/2023',
        endMonthYear: '06/2025',
      },
    ];
    const evalDoan = evaluateTruyenLuaPosition(termsWithoutHoi);
    assert.strictEqual(evalDoan.hasEligiblePosition, true, 'Bí thư Chi đoàn is eligible for WITHOUT_HOI');

    // Chức vụ không đủ ngưỡng (Hội viên thường)
    const termsInvalid: WhiteBirdOfficerTerm[] = [
      {
        id: 'term-member',
        position: 'Hội viên tích cực',
        unit: 'Chi hội 21TCLC_DT1',
        unitType: 'WITH_HOI',
        startMonthYear: '09/2023',
        endMonthYear: '06/2025',
      },
    ];
    const evalInvalid = evaluateTruyenLuaPosition(termsInvalid);
    assert.strictEqual(evalInvalid.hasEligiblePosition, false, 'Regular member is not eligible');
  });

  it('20. Cánh chim truyền lửa (TRUYEN_LUA) End-to-End: Kê khai đủ 3/3 thành phần theo Khoản 6.2 Điều 6, gắn loại minh chứng WB03 và nộp thành công', () => {
    // 1. Tạo hồ sơ Cánh chim truyền lửa (chỉ cho Cá nhân)
    const app = createWhiteBirdApplication({
      nominationTitle: 'Hồ sơ đề cử Cánh chim truyền lửa — Nguyễn Văn A',
      category: 'TRUYEN_LUA',
      nomineeType: 'INDIVIDUAL',
      nomineeName: 'Nguyễn Văn A',
      studentId: '102210001',
      institutionId: 'DUT',
      institutionName: 'Trường Đại học Bách khoa – ĐHĐN',
      schoolReviewUnitId: 'unit-dut',
      schoolReviewUnitName: 'Hội Sinh viên Trường Đại học Bách khoa',
      facultyName: 'Khoa Công nghệ Thông tin',
      className: '21TCLC_DT1',
      academicYear: '2025–2026',
      contactPhone: '0905123456',
      preparedByUserId: 'user-filer-1',
      preparedByUserName: 'Trần Thị B (Bí thư LCH)',
      preparedByUserEmail: 'tranthib@udn.vn',
    });

    assert.strictEqual(app.category, 'TRUYEN_LUA');
    assert.strictEqual(app.nomineeType, 'INDIVIDUAL');
    assert.strictEqual(app.nomineeName, 'Nguyễn Văn A');
    assert.strictEqual(app.preparedByUserName, 'Trần Thị B (Bí thư LCH)');

    // 2. Kê khai WB01: Văn bản đề nghị của cấp bộ Hội có thẩm quyền (Điều 5, Điều 6)
    updateWhiteBirdWB01(app.id, {
      nominatingUnitType: 'BCH_LIEN_CHI_HOI',
      nominatingUnitName: 'Ban Chấp hành Liên chi Hội Khoa Công nghệ Thông tin',
      nominatingDocumentNumber: '12-TTr/LCH-CNTT',
      nominatingDate: '2026-04-10',
      nominatorSignerName: 'Trần Thị B (Bí thư LCH)',
      endorsementSummary: 'Đồng chí Nguyễn Văn A là cán bộ Hội gương mẫu, có thời gian cống hiến 3 năm liền và đạt nhiều thành tích xuất sắc.',
    });
    addWhiteBirdEvidence(app.id, 'WB01', mockEv('tl20-wb01', 'Van_ban_de_nghi_xet_trao.pdf'));

    // 3. Kê khai WB02: Báo cáo thành tích cá nhân theo mẫu
    updateWhiteBirdWB02(app.id, {
      reportTitle: 'Báo cáo thành tích cá nhân đề nghị xét trao Giải thưởng Cánh chim trắng — Nguyễn Văn A',
      implementationPeriod: 'Giai đoạn 2023 – 2026',
      nomineeDateOfBirth: '15/08/2003',
      nomineeGender: 'NAM',
      nomineeEthnicity: 'Kinh',
      nomineeCurrentRole: 'Chi hội trưởng Chi hội 21TCLC_DT1',
      officerTerms: [
        {
          id: 'term-1',
          position: 'Chi hội phó',
          unit: 'Chi hội 21TCLC_DT1',
          unitType: 'WITH_HOI',
          startMonthYear: '09/2023',
          endMonthYear: '06/2024',
        },
        {
          id: 'term-2',
          position: 'Chi hội trưởng',
          unit: 'Chi hội 21TCLC_DT1',
          unitType: 'WITH_HOI',
          startMonthYear: '09/2024',
          endMonthYear: '06/2026',
          isCurrent: true,
        },
      ],
      annualAchievements: [
        {
          id: 'ach-1',
          academicYear: '2023–2024',
          roleOrPosition: 'Chi hội phó',
          achievementSummary: 'Hoàn thành xuất sắc nhiệm vụ công tác Hội cấp trường',
          awardLevel: 'TRUONG',
          documentReference: 'QĐ số 45/QĐ-HSV ngày 19/05/2024',
        },
        {
          id: 'ach-2',
          academicYear: '2024–2025',
          roleOrPosition: 'Chi hội trưởng',
          achievementSummary: 'Giấy khen Ban Thư ký Hội Sinh viên Đại học Đà Nẵng',
          awardLevel: 'DHDN',
          documentReference: 'QĐ số 89/QĐ-HSV-ĐHĐN ngày 20/05/2025',
        },
      ],
      academicAndPriority: {
        gpaText: '3.58 / 4.0',
        trainingScoreText: '95 / 100',
        sv5tRecognitions: 'Sinh viên 5 tốt cấp Trường năm 2024, Cấp ĐHĐN năm 2025',
        volunteerActivities: 'Đội phó Chiến dịch Mùa hè xanh 2024',
      },
      commitmentConfirmed: true,
    });
    addWhiteBirdEvidence(app.id, 'WB02', mockEv('tl20-wb02', 'Bao_cao_thanh_tich_co_xac_nhan.pdf'));

    // 4. Kê khai WB03: Tài liệu minh chứng chức vụ & thành tích (KHÔNG bắt buộc highestAwardLevel)
    updateWhiteBirdWB03(app.id, {
      awardOrRecognitionSummary: '1. Quyết định công nhận Chi hội trưởng 21TCLC_DT1\n2. Giấy khen HSV trường 2023-2024\n3. Bằng khen HSV ĐHĐN 2024-2025',
      decisionNumbersAndDates: 'QĐ số 45/QĐ-HSV, QĐ số 89/QĐ-HSV-ĐHĐN',
    });
    const evCv = mockEv('tl20-wb03-1', 'Quyet_dinh_chuc_vu.pdf');
    const evTk = mockEv('tl20-wb03-2', 'Bang_khen_hai_nam.pdf');
    addWhiteBirdEvidence(app.id, 'WB03', evCv);
    addWhiteBirdEvidence(app.id, 'WB03', evTk);

    // Gắn thẻ / category cho minh chứng WB03
    updateWhiteBirdEvidenceCategory(app.id, 'WB03', evCv.id, 'CHUC_VU');
    updateWhiteBirdEvidenceCategory(app.id, 'WB03', evTk.id, 'THANH_TICH_2_NAM');

    const updated = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    assert.strictEqual(
      updated.requirements.wb03.evidenceFiles.find((f) => f.id === evCv.id)?.evidenceCategory,
      'CHUC_VU',
      'Evidence category CHUC_VU must be saved'
    );
    assert.strictEqual(
      updated.requirements.wb03.evidenceFiles.find((f) => f.id === evTk.id)?.evidenceCategory,
      'THANH_TICH_2_NAM',
      'Evidence category THANH_TICH_2_NAM must be saved'
    );

    // 5. Kiểm tra tính sẵn sàng nộp (readiness)
    const readiness = validateWhiteBirdReadiness(updated);
    assert.strictEqual(readiness.isWb03Optional, false, 'WB03 is mandatory for TRUYEN_LUA');
    assert.strictEqual(readiness.totalRequired, 3, 'Must require 3 components (WB01, WB02, WB03)');
    assert.strictEqual(readiness.wb01Ready, true, 'WB01 is ready');
    assert.strictEqual(readiness.wb02Ready, true, 'WB02 is ready');
    assert.strictEqual(readiness.wb03Ready, true, 'WB03 is ready');
    assert.strictEqual(readiness.readyCount, 3, 'All 3 components are ready');
    assert.strictEqual(readiness.canSubmit, true, 'canSubmit must be true');
    assert.strictEqual(readiness.missingReasons.length, 0, 'No missing reasons');

    // 6. Nộp hồ sơ
    const submitResult = submitWhiteBirdApplication(app.id);
    assert.strictEqual(submitResult.success, true, 'Submission must succeed');
    assert.strictEqual(submitResult.application?.status, 'school_review', 'Status must move to unit screening');
  });

  it('21. Section 6.1: Tạo mới hồ sơ Truyền lửa: Lấy đúng tên cá nhân, WB02 mặc định đúng tiêu đề, không dính "DanangBooth"', () => {
    hydrateWhiteBirdStore();
    const app = createWhiteBirdApplication({
      category: 'TRUYEN_LUA',
      nomineeType: 'INDIVIDUAL',
      nomineeName: 'Trần Văn Bảo',
      institutionName: 'Trường Đại học Bách khoa – ĐHĐN',
    });

    assert.strictEqual(app.category, 'TRUYEN_LUA');
    assert.strictEqual(app.nomineeType, 'INDIVIDUAL');
    assert.strictEqual(app.nomineeName, 'Trần Văn Bảo');
    assert.strictEqual(
      app.nominationTitle,
      'Báo cáo thành tích cá nhân – Trần Văn Bảo',
      'TRUYEN_LUA default title must be Báo cáo thành tích cá nhân – [Họ tên]'
    );
    assert.strictEqual(
      app.requirements.wb02.reportTitle,
      'Báo cáo thành tích cá nhân – Trần Văn Bảo',
      'WB02 reportTitle must match nominationTitle'
    );
    assert.ok(
      !app.nominationTitle.includes('DanangBooth'),
      'Must not contain DanangBooth placeholder'
    );
  });

  it('22. Section 6.2: Chuyển đổi giữa Sáng tạo (tập thể/dự án) và Truyền lửa (cá nhân): Dữ liệu phân lập tuyệt đối, không rò rỉ tên', () => {
    hydrateWhiteBirdStore();
    // 1. Tạo hồ sơ Sáng tạo với tên dự án
    const appSt = createWhiteBirdApplication({
      category: 'SANG_TAO',
      nomineeType: 'COLLECTIVE',
      nomineeName: 'Nhóm Sáng tạo Trẻ',
      nominationTitle: 'Dự án Lọc nước Thông minh DanangBooth',
    });
    assert.strictEqual(appSt.nominationTitle, 'Dự án Lọc nước Thông minh DanangBooth');

    // 2. Tạo hồ sơ Truyền lửa cá nhân
    const appTl = createWhiteBirdApplication({
      category: 'TRUYEN_LUA',
      nomineeType: 'INDIVIDUAL',
      nomineeName: 'Lê Thị Thu Thảo',
    });

    // Kiểm tra tính phân lập dữ liệu
    assert.strictEqual(appTl.nomineeName, 'Lê Thị Thu Thảo');
    assert.strictEqual(appTl.nominationTitle, 'Báo cáo thành tích cá nhân – Lê Thị Thu Thảo');
    assert.ok(!appTl.nominationTitle.includes('DanangBooth'), 'TRUYEN_LUA must not leak SANG_TAO project title');
    assert.ok(!appTl.requirements.wb02.reportTitle.includes('DanangBooth'), 'WB02 title must not leak project title');

    // Cập nhật WB02 của Truyền lửa không ảnh hưởng Sáng tạo
    updateWhiteBirdWB02(appTl.id, {
      nomineePhone: '0905123456',
      nomineeYearOfStudy: 'Năm thứ tư',
      nomineePoliticalStatus: 'Đảng viên Đảng Cộng sản Việt Nam',
    });

    const allApps = getAllWhiteBirdApplications();
    const fetchedSt = allApps.find((a) => a.id === appSt.id)!;
    const fetchedTl = allApps.find((a) => a.id === appTl.id)!;

    assert.strictEqual(fetchedSt.nominationTitle, 'Dự án Lọc nước Thông minh DanangBooth');
    assert.strictEqual(fetchedTl.requirements.wb02.nomineePhone, '0905123456');
    assert.strictEqual(fetchedTl.requirements.wb02.nomineeYearOfStudy, 'Năm thứ tư');
    assert.strictEqual(fetchedTl.requirements.wb02.nomineePoliticalStatus, 'Đảng viên Đảng Cộng sản Việt Nam');
    assert.strictEqual(fetchedSt.requirements.wb02.nomineeYearOfStudy, undefined);
  });

  it('23. Section 6.3: Kê khai nhiều chức vụ gối nhau: Tổng tháng không bị cộng trùng (Union calculation)', () => {
    // Term 1: 09/2023 - 06/2024 (10 months)
    // Term 2: 01/2024 - 12/2024 (12 months, overlaps from 01/2024 to 06/2024)
    // Union should span 09/2023 to 12/2024 = 16 months (not 10 + 12 = 22)
    const terms: WhiteBirdOfficerTerm[] = [
      {
        id: 'term-overlap-1',
        position: 'Ủy viên Ban Chấp hành Chi hội',
        unit: 'Chi hội 21TCLC_DT1',
        unitType: 'WITH_HOI',
        startMonthYear: '09/2023',
        endMonthYear: '06/2024',
        isCurrent: false,
      },
      {
        id: 'term-overlap-2',
        position: 'Phó Chủ nhiệm CLB Học thuật',
        unit: 'CLB Học thuật DUT',
        unitType: 'WITH_HOI',
        startMonthYear: '01/2024',
        endMonthYear: '12/2024',
        isCurrent: false,
      },
    ];

    const result = calculateOfficerServiceMonths(terms);
    assert.strictEqual(result.totalMonths, 16, 'Overlapping terms must be unified to 16 months, not 22 months');
  });

  it('24. Section 6.4: Kê khai chức vụ < 24 tháng: Hệ thống cảnh báo tư vấn, không cản trở nộp hồ sơ', () => {
    hydrateWhiteBirdStore();
    const app = createTestApplication('TRUYEN_LUA', 'INDIVIDUAL');
    app.nomineeName = 'Hoàng Văn Nam';
    app.nominationTitle = 'Báo cáo thành tích cá nhân – Hoàng Văn Nam';

    // Nhiệm kỳ chỉ có 10 tháng (< 24 tháng)
    const terms: WhiteBirdOfficerTerm[] = [
      {
        id: 'term-short',
        position: 'Chi hội trưởng',
        unit: 'Chi hội 21TCLC_DT1',
        unitType: 'WITH_HOI',
        startMonthYear: '09/2024',
        endMonthYear: '06/2025',
        isCurrent: false,
      },
    ];

    const serviceResult = calculateOfficerServiceMonths(terms);
    assert.strictEqual(serviceResult.totalMonths, 10);
    assert.strictEqual(serviceResult.meetsTwoYearsRequirement, false);
    assert.ok(
      serviceResult.recommendation?.includes('Lưu ý hỗ trợ thẩm định') ||
      serviceResult.recommendation?.includes('Điểm c khoản 4.2 Điều 4'),
      'Recommendation warning must indicate advisory nature'
    );

    // Kê khai WB01
    updateWhiteBirdWB01(app.id, {
      nominatingUnitType: 'BTK_HSV_TRUONG',
      nominatingUnitName: 'Ban Thư ký Hội Sinh viên Trường Đại học Bách khoa',
      nominatorSignerName: 'Phan Văn Hiếu',
      endorsementSummary: 'Ban Chấp hành Hội Sinh viên trường nhất trí đề cử đồng chí Hoàng Văn Nam xét trao Giải thưởng Cánh chim trắng.',
    });
    addWhiteBirdEvidence(app.id, 'WB01', mockEv('ev-wb01-short', 'Van_ban_de_nghi.pdf'));

    // Kê khai WB02 với nhiệm kỳ 10 tháng
    updateWhiteBirdWB02(app.id, {
      officerTerms: terms,
      annualAchievements: [
        {
          id: 'ach-1',
          academicYear: '2023–2024',
          roleOrPosition: 'Chi hội trưởng',
          achievementSummary: 'Hoàn thành xuất sắc nhiệm vụ',
          awardLevel: 'TRUONG',
          documentReference: 'QĐ số 10/QĐ-HSV',
        },
        {
          id: 'ach-2',
          academicYear: '2024–2025',
          roleOrPosition: 'Chi hội trưởng',
          achievementSummary: 'Hoàn thành xuất sắc nhiệm vụ',
          awardLevel: 'DHDN',
          documentReference: 'QĐ số 20/QĐ-HSV-ĐHĐN',
        },
      ],
      commitmentConfirmed: true,
    });
    addWhiteBirdEvidence(app.id, 'WB02', mockEv('ev-wb02-short', 'Bao_cao_thanh_tich.pdf'));

    // Kê khai WB03
    updateWhiteBirdWB03(app.id, {
      awardOrRecognitionSummary: 'Minh chứng chức vụ và thành tích 2 năm',
    });
    addWhiteBirdEvidence(app.id, 'WB03', mockEv('ev-wb03-short', 'Minh_chung.pdf'));

    const updatedApp = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    const readiness = validateWhiteBirdReadiness(updatedApp);

    // Báo cáo chức vụ < 24 tháng không cản trở nộp
    assert.strictEqual(readiness.wb02Ready, true, 'WB02 is ready even if tenure < 24 months (advisory review criteria)');
    assert.strictEqual(readiness.canSubmit, true, 'canSubmit must be true because 24-month is advisory review guideline');
  });

  it('25. Section 6.5: Kê khai thành tích 2 năm không liên tục: Hệ thống hiển thị cảnh báo hướng dẫn rõ ràng', () => {
    // 2 năm cách nhau: 2021–2022 và 2023–2024 (thiếu 2022–2023)
    const gapAchievements: WhiteBirdAnnualAchievement[] = [
      {
        id: 'ach-gap-1',
        academicYear: '2021–2022',
        roleOrPosition: 'Chi hội phó',
        achievementSummary: 'Giấy khen HSV trường',
        awardLevel: 'TRUONG',
      },
      {
        id: 'ach-gap-2',
        academicYear: '2023–2024',
        roleOrPosition: 'Chi hội trưởng',
        achievementSummary: 'Bằng khen HSV ĐHĐN',
        awardLevel: 'DHDN',
      },
    ];

    const evalResult = checkConsecutiveAnnualAchievements(gapAchievements);
    assert.strictEqual(evalResult.hasTwoConsecutiveYears, false, 'Must identify non-consecutive academic years');
    assert.ok(
      evalResult.explanation.includes('chưa đảm bảo tính liên tục'),
      'Explanation must explain non-consecutive gap'
    );
  });

  it('26. Section 6.6: Kê khai 2 năm bằng 1 Giấy khen + 1 văn bản công nhận khác: Hệ thống chấp nhận và validate thành công', () => {
    const validConsecutive: WhiteBirdAnnualAchievement[] = [
      {
        id: 'ach-v-1',
        academicYear: '2023–2024',
        roleOrPosition: 'Ủy viên BCH Hội Sinh viên Trường',
        achievementSummary: 'Giấy khen Ban Thư ký Hội Sinh viên Trường Đại học Bách khoa',
        awardLevel: 'TRUONG',
        documentReference: 'Giấy khen số 45/GK-HSV ngày 15/05/2024',
      },
      {
        id: 'ach-v-2',
        academicYear: '2024–2025',
        roleOrPosition: 'Phó Chủ tịch Hội Sinh viên Trường',
        achievementSummary: 'Quyết định công nhận Hoàn thành xuất sắc nhiệm vụ công tác Hội của Đoàn TNCS Hồ Chí Minh TP Đà Nẵng',
        awardLevel: 'THANH_PHO',
        documentReference: 'Quyết định số 118/QĐ-TĐTN ngày 20/06/2025',
      },
    ];

    const evalResult = checkConsecutiveAnnualAchievements(validConsecutive);
    assert.strictEqual(evalResult.hasTwoConsecutiveYears, true, '1 Giấy khen + 1 văn bản công nhận khác ở 2 năm liên tiếp phải hợp lệ');
    assert.strictEqual(evalResult.consecutiveYears?.length, 2);
    assert.ok(
      evalResult.explanation.includes('Đã đáp ứng tiêu chuẩn'),
      'Must confirm consecutive years requirement is met'
    );
  });

  it('27. Section 6.7: Tải file WB03, phân loại thẻ, điền số hiệu và bấm Tự động tổng hợp danh mục: WB03 tóm tắt cập nhật đúng định dạng', () => {
    hydrateWhiteBirdStore();
    const app = createTestApplication('TRUYEN_LUA', 'INDIVIDUAL');

    const file1 = mockEv('f-cv', 'Quyet_dinh_chi_dinh_BCH.pdf');
    const file2 = mockEv('f-ach', 'Giay_khen_HSV_DHDN_2024.pdf');
    const file3 = mockEv('f-gpa', 'Bang_diem_tich_luy_DRL.pdf');

    addWhiteBirdEvidence(app.id, 'WB03', file1);
    addWhiteBirdEvidence(app.id, 'WB03', file2);
    addWhiteBirdEvidence(app.id, 'WB03', file3);

    // Cập nhật metadata từng tệp
    updateWhiteBirdEvidenceMetadata(app.id, 'WB03', file1.id, {
      evidenceCategory: 'CHUC_VU',
      documentReference: 'QĐ số 12/QĐ-HSV',
    });
    updateWhiteBirdEvidenceMetadata(app.id, 'WB03', file2.id, {
      evidenceCategory: 'THANH_TICH_2_NAM',
      academicYear: '2023–2024',
      documentReference: 'QĐ số 98/QĐ-ĐHĐN',
    });
    updateWhiteBirdEvidenceMetadata(app.id, 'WB03', file3.id, {
      evidenceCategory: 'HOC_TAP_REN_LUYEN',
      documentReference: 'Bảng điểm xác nhận ngày 10/06/2025',
    });

    const updatedApp = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    const files = updatedApp.requirements.wb03.evidenceFiles;

    const synthesized = synthesizeTruyenLuaWb03Summary(files);
    assert.ok(
      synthesized.includes('Quyet_dinh_chi_dinh_BCH.pdf — Số hiệu: QĐ số 12/QĐ-HSV'),
      'Must format file 1 with document reference'
    );
    assert.ok(
      synthesized.includes('Thành tích xuất sắc 02 năm liên tục'),
      'Must format file 2 with consecutive achievement category label'
    );
    assert.ok(
      synthesized.includes('Năm học: 2023–2024'),
      'Must format file 2 with academic year'
    );
    assert.ok(
      synthesized.includes('Bang_diem_tich_luy_DRL.pdf'),
      'Must include file 3'
    );

    // Lưu vào WB03
    updateWhiteBirdWB03(app.id, { awardOrRecognitionSummary: synthesized });
    const finalApp = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    assert.strictEqual(finalApp.requirements.wb03.awardOrRecognitionSummary, synthesized);
  });

  it('28. Section 6.8: Nộp hồ sơ thiếu WB03: Bị chặn với lý do rõ ràng', () => {
    hydrateWhiteBirdStore();
    const app = createTestApplication('TRUYEN_LUA', 'INDIVIDUAL');

    // Hoàn tất WB01
    updateWhiteBirdWB01(app.id, {
      nominatingUnitType: 'BTK_HSV_TRUONG',
      nominatingUnitName: 'Ban Thư ký Hội Sinh viên Đại học Bách khoa',
      nominatorSignerName: 'Phan Văn Hiếu',
      endorsementSummary: 'Ban Chấp hành đề cử cá nhân xuất sắc.',
    });
    addWhiteBirdEvidence(app.id, 'WB01', mockEv('wb01-only', 'WB01_De_nghi.pdf'));

    // Hoàn tất WB02
    updateWhiteBirdWB02(app.id, {
      officerTerms: [
        {
          id: 'term-sample',
          position: 'Chi hội trưởng',
          unit: 'Chi hội 21TCLC_DT1',
          unitType: 'WITH_HOI',
          startMonthYear: '09/2023',
          endMonthYear: '06/2025',
          isCurrent: false,
        },
      ],
      commitmentConfirmed: true,
    });
    addWhiteBirdEvidence(app.id, 'WB02', mockEv('wb02-only', 'WB02_Bao_cao.pdf'));

    // WB03 để trống hoàn toàn
    const currentApp = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    const readiness = validateWhiteBirdReadiness(currentApp);

    assert.strictEqual(readiness.wb01Ready, true);
    assert.strictEqual(readiness.wb02Ready, true);
    assert.strictEqual(readiness.wb03Ready, false, 'WB03 must be not ready');
    assert.strictEqual(readiness.canSubmit, false, 'canSubmit must be false when WB03 is missing');
    assert.ok(
      readiness.missingReasons.some((r) => r.includes('WB03')),
      'Missing reasons must mention WB03'
    );

    // Thử nộp hồ sơ sẽ bị từ chối
    const submitRes = submitWhiteBirdApplication(app.id);
    assert.strictEqual(submitRes.success, false);
    assert.ok(
      submitRes.error?.includes('WB03') || submitRes.error?.includes('chưa hoàn thiện'),
      'Submission error must explain missing requirements'
    );
  });

  it('29. Section 6.9: Nộp hồ sơ đủ 3/3: Phân biệt rõ Người nộp và Cá nhân được đề cử, nộp thành công và chuyển sang sơ tuyển cấp đơn vị', () => {
    hydrateWhiteBirdStore();
    const app = createTestApplication('TRUYEN_LUA', 'INDIVIDUAL');
    app.preparedByUserName = 'Trần Văn Nộp Trực Tuyến';
    app.nomineeName = 'Nguyễn Thị Được Đề Cử';

    assert.notStrictEqual(
      app.preparedByUserName,
      app.nomineeName,
      'Submitter and nominee must be distinct entities'
    );

    // Kê khai đủ WB01, WB02, WB03
    updateWhiteBirdWB01(app.id, {
      nominatingUnitType: 'BTK_HSV_TRUONG',
      nominatingUnitName: 'BCH HSV Trường',
      nominatorSignerName: 'Trần Văn Ký',
      endorsementSummary: 'BCH Hội Sinh viên giới thiệu đồng chí Nguyễn Thị Được Đề Cử.',
    });
    addWhiteBirdEvidence(app.id, 'WB01', mockEv('ev-wb01-full', 'wb01.pdf'));

    updateWhiteBirdWB02(app.id, {
      officerTerms: [
        {
          id: 'term-full-1',
          position: 'Ủy viên BCH Hội Sinh viên Trường',
          unit: 'Hội Sinh viên Trường Đại học Bách khoa',
          unitType: 'WITH_HOI',
          startMonthYear: '09/2023',
          endMonthYear: '06/2025',
          isCurrent: false,
        },
      ],
      commitmentConfirmed: true,
    });
    addWhiteBirdEvidence(app.id, 'WB02', mockEv('ev-wb02-full', 'wb02.pdf'));

    updateWhiteBirdWB03(app.id, {
      awardOrRecognitionSummary: 'Danh mục minh chứng đầy đủ',
    });
    addWhiteBirdEvidence(app.id, 'WB03', mockEv('ev-wb03-full', 'wb03.pdf'));

    const readyApp = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    const readiness = validateWhiteBirdReadiness(readyApp);
    assert.strictEqual(readiness.canSubmit, true);
    assert.strictEqual(readiness.readyCount, 3);

    const submitRes = submitWhiteBirdApplication(app.id);
    assert.strictEqual(submitRes.success, true);
    assert.strictEqual(submitRes.application?.status, 'school_review');
    assert.ok(submitRes.application?.submittedAt, 'submittedAt must be set');
  });

  it('30. Section 6.10: Tải lại trang (F5) / Khởi động lại store: Dữ liệu WB02 và WB03 Truyền lửa giữ nguyên vẹn', async () => {
    hydrateWhiteBirdStore();
    const app = createTestApplication('TRUYEN_LUA', 'INDIVIDUAL');

    // Lưu các trường đặc thù Truyền lửa
    updateWhiteBirdWB02(app.id, {
      nomineeYearOfStudy: 'Năm thứ ba',
      nomineePoliticalStatus: 'Đoàn viên TNCS Hồ Chí Minh',
      officerTerms: [
        {
          id: 'term-persist-1',
          position: 'Ủy viên BCH Chi hội',
          unit: 'Chi hội 21TCLC_DT1',
          unitType: 'WITH_HOI',
          startMonthYear: '09/2023',
          endMonthYear: 'Hiện nay',
          isCurrent: true,
        },
      ],
      annualAchievements: [
        {
          id: 'ach-persist-1',
          academicYear: '2023–2024',
          roleOrPosition: 'Ủy viên BCH Chi hội',
          achievementSummary: 'Hoàn thành tốt công tác Hội',
          awardLevel: 'TRUONG',
          documentReference: 'Giấy khen số 15/GK',
        },
      ],
      academicAndPriority: {
        gpaText: '3.62 / 4.0',
        trainingScoreText: '92 / 100',
        sv5tRecognitions: 'Sinh viên 5 tốt cấp Trường',
        volunteerActivities: 'Tiếp sức mùa thi 2024',
        scientificResearch: 'Đề tài NCKH sinh viên cấp khoa',
        otherAwards: 'Giải Khuyến khích Hội thi Tin học trẻ',
      },
      commitmentConfirmed: true,
    });

    const file = mockEv('f-persist-1', 'Minh_chung_chuc_vu.pdf');
    addWhiteBirdEvidence(app.id, 'WB03', file);
    updateWhiteBirdEvidenceMetadata(app.id, 'WB03', file.id, {
      evidenceCategory: 'CHUC_VU',
      documentReference: 'QĐ 123/QĐ',
      academicYear: '2023–2024',
    });

    // Giả lập F5 / rehydrate
    const rehydratedApps = await hydrateWhiteBirdStore();
    const rehydrated = rehydratedApps.find((a) => a.id === app.id)!;

    assert.ok(rehydrated, 'Application must exist after rehydration');
    assert.strictEqual(rehydrated.requirements.wb02.nomineeYearOfStudy, 'Năm thứ ba');
    assert.strictEqual(rehydrated.requirements.wb02.nomineePoliticalStatus, 'Đoàn viên TNCS Hồ Chí Minh');
    assert.strictEqual(rehydrated.requirements.wb02.officerTerms?.[0].endMonthYear, 'Hiện nay');
    assert.strictEqual(rehydrated.requirements.wb02.annualAchievements?.[0].documentReference, 'Giấy khen số 15/GK');
    assert.strictEqual(rehydrated.requirements.wb02.academicAndPriority?.gpaText, '3.62 / 4.0');
    assert.strictEqual(rehydrated.requirements.wb02.academicAndPriority?.otherAwards, 'Giải Khuyến khích Hội thi Tin học trẻ');

    const wb03File = rehydrated.requirements.wb03.evidenceFiles.find((f) => f.id === file.id)!;
    assert.strictEqual(wb03File.evidenceCategory, 'CHUC_VU');
    assert.strictEqual(wb03File.documentReference, 'QĐ 123/QĐ');
    assert.strictEqual(wb03File.academicYear, '2023–2024');
  });

  it('31. Section 6.11: Không ảnh hưởng đến Ươm mầm (2/2) và Sáng tạo (3/3)', () => {
    hydrateWhiteBirdStore();

    // 1. Kiểm tra Ươm mầm: 2/2 bắt buộc (WB01 + WB02), WB03 là tùy chọn
    const uomMam = createTestApplication('UOM_MAM', 'COLLECTIVE');
    updateWhiteBirdWB01(uomMam.id, {
      nominatingUnitType: 'BTK_HSV_TRUONG',
      nominatingUnitName: 'BCH HSV Bách khoa',
      nominatorSignerName: 'Phan Văn Hiếu',
      endorsementSummary: 'Mô hình tiêu biểu được BCH Hội Sinh viên trường giới thiệu.',
    });
    addWhiteBirdEvidence(uomMam.id, 'WB01', mockEv('um-wb01', 'wb01.pdf'));
    updateWhiteBirdWB02(uomMam.id, {
      reportTitle: 'Mô hình Ngân hàng Minh chứng',
      solutionAndExecution: 'Phát triển mô hình số hóa ngân hàng minh chứng',
      impactAndResults: 'Tiếp cận hơn 3000 sinh viên tại ĐHĐN',
      commitmentConfirmed: true,
    });
    addWhiteBirdEvidence(uomMam.id, 'WB02', mockEv('um-wb02', 'wb02.pdf'));

    const umUpdated = getAllWhiteBirdApplications().find((a) => a.id === uomMam.id)!;
    const umReadiness = validateWhiteBirdReadiness(umUpdated);
    assert.strictEqual(umReadiness.isWb03Optional, true, 'UOM_MAM WB03 must be optional');
    assert.strictEqual(umReadiness.totalRequired, 2, 'UOM_MAM requires 2 mandatory components');
    assert.strictEqual(umReadiness.readyCount, 2, 'Ready count is 2/2');
    assert.strictEqual(umReadiness.canSubmit, true, 'UOM_MAM can submit with 2/2');

    // 2. Kiểm tra Sáng tạo: Bắt buộc 3/3 (WB01 + WB02 + WB03)
    const sangTao = createTestApplication('SANG_TAO', 'COLLECTIVE');
    updateWhiteBirdWB01(sangTao.id, {
      nominatingUnitType: 'BTK_HSV_TRUONG',
      nominatingUnitName: 'BCH HSV Bách khoa',
      nominatorSignerName: 'Phan Văn Hiếu',
      endorsementSummary: 'Đề tài sáng tạo đạt giải cấp Đại học Đà Nẵng.',
    });
    addWhiteBirdEvidence(sangTao.id, 'WB01', mockEv('st-wb01', 'wb01.pdf'));
    updateWhiteBirdWB02(sangTao.id, {
      reportTitle: 'Giải pháp Sáng tạo IoT',
      solutionAndExecution: 'Thiết kế bo mạch IoT thông minh',
      impactAndResults: 'Triển khai thực tế tại 3 tòa nhà',
      leadRepresentative: 'Trần Văn Kỹ sư',
      commitmentConfirmed: true,
    });
    addWhiteBirdEvidence(sangTao.id, 'WB02', mockEv('st-wb02', 'wb02.pdf'));

    // Sáng tạo mới có WB01 + WB02 -> Chưa đủ 3/3
    const stPartial = getAllWhiteBirdApplications().find((a) => a.id === sangTao.id)!;
    const stPartialReadiness = validateWhiteBirdReadiness(stPartial);
    assert.strictEqual(stPartialReadiness.isWb03Optional, false, 'SANG_TAO WB03 is mandatory');
    assert.strictEqual(stPartialReadiness.totalRequired, 3, 'SANG_TAO requires 3 components');
    assert.strictEqual(stPartialReadiness.readyCount, 2);
    assert.strictEqual(stPartialReadiness.canSubmit, false, 'SANG_TAO cannot submit without WB03');

    // Bổ sung WB03 cho Sáng tạo
    updateWhiteBirdWB03(sangTao.id, {
      awardOrRecognitionSummary: 'Giải Nhất Cuộc thi Sáng tạo Khởi nghiệp SV ĐHĐN',
    });
    addWhiteBirdEvidence(sangTao.id, 'WB03', mockEv('st-wb03', 'wb03_giai_thuong.pdf'));

    const stComplete = getAllWhiteBirdApplications().find((a) => a.id === sangTao.id)!;
    const stCompleteReadiness = validateWhiteBirdReadiness(stComplete);
    assert.strictEqual(stCompleteReadiness.readyCount, 3);
    assert.strictEqual(stCompleteReadiness.canSubmit, true, 'SANG_TAO can submit with 3/3');
  });
  // =========================================================================
  // SECTION 10 ACCEPTANCE TEST SUITE (15 SCENARIOS)
  // =========================================================================

  it('32. Scenario 1: Hồ sơ mới chưa có dữ liệu → canSubmit = false, hiển thị rõ các lý do thiếu thành phần', () => {
    hydrateWhiteBirdStore();
    const app = createTestApplication('TRUYEN_LUA', 'INDIVIDUAL');
    const readiness = validateWhiteBirdReadiness(app);

    assert.strictEqual(readiness.canSubmit, false, 'Hồ sơ mới chưa có dữ liệu không thể nộp');
    assert.strictEqual(readiness.readyCount, 0, 'Chưa có thành phần nào hoàn thiện');
    assert.strictEqual(readiness.totalRequired, 3, 'Truyền lửa bắt buộc đủ 3 thành phần');
    assert.ok(readiness.missingReasons.some((r) => r.includes('WB01')), 'Phải báo thiếu WB01');
    assert.ok(readiness.missingReasons.some((r) => r.includes('WB02')), 'Phải báo thiếu WB02');
    assert.ok(readiness.missingReasons.some((r) => r.includes('WB03')), 'Phải báo thiếu WB03');
  });

  it('33. Scenario 2: Hồ sơ cá nhân chưa hoàn thiện → syncApplicationWithProfile đồng bộ an toàn các trường hiện có, không crash', () => {
    hydrateWhiteBirdStore();
    const app = createTestApplication('TRUYEN_LUA', 'INDIVIDUAL');

    // Sparse profile with missing fields
    const partialProfile: StudentProfileDto = {
      fullName: 'Phan Thị Minh Hằng',
      studentCode: '102220999',
      gender: '',
      dateOfBirth: '',
      ethnicity: '',
      academicYearNumber: 0,
      educationLevel: 'Đại học',
      className: '',
      homeProvince: '',
      institutionId: 'DUT',
      unionPosition: '',
      politicalStatus: '',
      phoneNumber: '',
      email: '',
    };

    const synced = syncApplicationWithProfile(app.id, partialProfile);
    assert.ok(synced, 'Đồng bộ không được trả về null');
    assert.strictEqual(synced.nomineeName, 'Phan Thị Minh Hằng');
    assert.strictEqual(synced.studentId, '102220999');

    // Các trường trống không ghi đè dữ liệu rác
    const updated = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    assert.strictEqual(updated.nomineeName, 'Phan Thị Minh Hằng');
    assert.strictEqual(updated.requirements.wb02.nomineeDateOfBirth, undefined);
  });

  it('34. Scenario 3: Hồ sơ cá nhân đã hoàn thiện → syncApplicationWithProfile tự động điền đầy đủ thông tin cá nhân vào WB02', () => {
    hydrateWhiteBirdStore();
    const app = createTestApplication('TRUYEN_LUA', 'INDIVIDUAL');

    const fullProfile: StudentProfileDto = {
      fullName: 'Trần Thị Thu Thảo',
      studentCode: '102220199',
      gender: 'Nữ',
      dateOfBirth: '15/08/2004',
      ethnicity: 'Kinh',
      academicYearNumber: 3,
      educationLevel: 'Đại học chính quy',
      className: '22T_DT2',
      homeProvince: 'Đà Nẵng',
      institutionId: 'DUT',
      institutionName: 'Trường Đại học Bách khoa – ĐHĐN',
      unionPosition: 'Ủy viên Ban Chấp hành Liên chi đoàn',
      politicalStatus: 'Đảng viên',
      phoneNumber: '0905999888',
      email: 'thuthao@dut.udn.vn',
    };

    const synced = syncApplicationWithProfile(app.id, fullProfile);
    assert.ok(synced);
    assert.strictEqual(synced.nomineeName, 'Trần Thị Thu Thảo');
    assert.strictEqual(synced.studentId, '102220199');
    assert.strictEqual(synced.className, '22T_DT2');
    assert.strictEqual(synced.contactPhone, '0905999888');

    const wb02 = synced.requirements.wb02;
    assert.strictEqual(wb02.nomineeDateOfBirth, '15/08/2004');
    assert.strictEqual(wb02.nomineeGender, 'NU');
    assert.strictEqual(wb02.nomineeEthnicity, 'Kinh');
    assert.strictEqual(wb02.nomineeHometown, 'Đà Nẵng');
    assert.strictEqual(wb02.nomineeYearOfStudy, 'Năm thứ 3');
    assert.strictEqual(wb02.nomineeClass, '22T_DT2');
    assert.strictEqual(wb02.nomineePhone, '0905999888');
    assert.strictEqual(wb02.nomineeEmail, 'thuthao@dut.udn.vn');
    assert.strictEqual(wb02.nomineeCurrentRole, 'Ủy viên Ban Chấp hành Liên chi đoàn');
    assert.strictEqual(wb02.nomineePoliticalStatus, 'DANG_VIEN');
  });

  it('35. Scenario 4: Cập nhật thông tin cá nhân trong giai đoạn bản nháp → hồ sơ nháp tự động cập nhật, bảo toàn lịch sử chức vụ và thành tích', () => {
    hydrateWhiteBirdStore();
    const app = createTestApplication('TRUYEN_LUA', 'INDIVIDUAL');

    // Nhập lịch sử chức vụ và thành tích tự kê khai
    const customTerms: WhiteBirdOfficerTerm[] = [
      {
        id: 'term-custom-1',
        position: 'Bí thư Chi đoàn',
        unit: 'Chi đoàn 22T_DT2',
        unitType: 'WITHOUT_HOI',
        startMonthYear: '09/2023',
        endMonthYear: '06/2024',
        isCurrent: false,
      },
    ];
    const customAchs: WhiteBirdAnnualAchievement[] = [
      {
        id: 'ach-custom-1',
        academicYear: '2023–2024',
        roleOrPosition: 'Bí thư Chi đoàn',
        achievementSummary: 'Hoàn thành xuất sắc nhiệm vụ',
        awardLevel: 'CO_SO',
      },
    ];
    updateWhiteBirdWB02(app.id, {
      nomineeCurrentRole: 'Chưa giữ chức vụ',
      officerTerms: customTerms,
      annualAchievements: customAchs,
      commitmentConfirmed: true,
    });
    const evidence = mockEv('wb02-role-sync', 'qua-trinh-cong-tac.pdf');
    addWhiteBirdEvidence(app.id, 'WB02', evidence);

    // Profile được sinh viên chỉnh sửa số điện thoại và xếp loại
    const updatedProfile: StudentProfileDto = {
      fullName: 'Trần Thị Thu Thảo',
      studentCode: '102220199',
      gender: 'Nữ',
      dateOfBirth: '15/08/2004',
      ethnicity: 'Kinh',
      academicYearNumber: 4, // Lên năm thứ 4
      educationLevel: 'Đại học chính quy',
      className: '22T_DT2',
      homeProvince: 'Đà Nẵng',
      institutionId: 'DUT',
      unionPosition: 'Phó Bí thư Liên chi đoàn', // Thăng cấp
      politicalStatus: 'Đảng viên',
      phoneNumber: '0905111222', // Đổi số điện thoại mới
      email: 'thuthao_new@dut.udn.vn',
    };

    const synced = syncApplicationWithProfile(app.id, updatedProfile)!;
    assert.strictEqual(synced.requirements.wb02.nomineePhone, '0905111222');
    assert.strictEqual(synced.requirements.wb02.nomineeEmail, 'thuthao_new@dut.udn.vn');
    assert.strictEqual(synced.requirements.wb02.nomineeYearOfStudy, 'Năm thứ 4');
    assert.strictEqual(synced.requirements.wb02.nomineeCurrentRole, 'Phó Bí thư Liên chi đoàn');

    // Lịch sử chức vụ và thành tích xuất sắc không bị ghi đè hay mất
    assert.deepStrictEqual(synced.requirements.wb02.officerTerms, customTerms);
    assert.deepStrictEqual(synced.requirements.wb02.annualAchievements, customAchs);
    assert.deepStrictEqual(synced.requirements.wb02.evidenceFiles, [evidence]);
    assert.strictEqual(synced.requirements.wb02.commitmentConfirmed, true);

    const missingRole = syncApplicationWithProfile(app.id, { ...updatedProfile, unionPosition: '  ' });
    assert.strictEqual(missingRole, synced);

    const noRoleProfile = { ...updatedProfile, unionPosition: 'Không giữ chức vụ' };
    const noRole = syncApplicationWithProfile(app.id, noRoleProfile);
    assert.strictEqual(noRole?.requirements.wb02.nomineeCurrentRole, 'Không giữ chức vụ');
    assert.strictEqual(syncApplicationWithProfile(app.id, noRoleProfile), noRole);
  });

  it('36. Scenario 5: Thêm, sửa, xóa nhiều giai đoạn công tác trong WB02 → mảng officerTerms phản ánh chính xác', () => {
    hydrateWhiteBirdStore();
    const app = createTestApplication('TRUYEN_LUA', 'INDIVIDUAL');

    // 1. Thêm 2 giai đoạn công tác
    const term1: WhiteBirdOfficerTerm = {
      id: 'term-step-1',
      position: 'Ủy viên Ban Chấp hành Chi hội',
      unit: 'Chi hội 22T_DT2',
      unitType: 'WITH_HOI',
      startMonthYear: '09/2022',
      endMonthYear: '06/2023',
      isCurrent: false,
    };
    const term2: WhiteBirdOfficerTerm = {
      id: 'term-step-2',
      position: 'Chi hội trưởng',
      unit: 'Chi hội 22T_DT2',
      unitType: 'WITH_HOI',
      startMonthYear: '09/2023',
      endMonthYear: '06/2024',
      isCurrent: false,
    };
    updateWhiteBirdWB02(app.id, { officerTerms: [term1, term2] });

    let current = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    assert.strictEqual(current.requirements.wb02.officerTerms?.length, 2);

    // 2. Chỉnh sửa term2 thành đương nhiệm
    const modifiedTerms = current.requirements.wb02.officerTerms!.map((t) =>
      t.id === 'term-step-2' ? { ...t, isCurrent: true, endMonthYear: 'Hiện nay' } : t
    );
    updateWhiteBirdWB02(app.id, { officerTerms: modifiedTerms });

    current = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    const modifiedTerm2 = current.requirements.wb02.officerTerms!.find((t) => t.id === 'term-step-2')!;
    assert.strictEqual(modifiedTerm2.isCurrent, true);
    assert.strictEqual(modifiedTerm2.endMonthYear, 'Hiện nay');

    // 3. Xóa term1
    const remainingTerms = current.requirements.wb02.officerTerms!.filter((t) => t.id !== 'term-step-1');
    updateWhiteBirdWB02(app.id, { officerTerms: remainingTerms });

    current = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    assert.strictEqual(current.requirements.wb02.officerTerms?.length, 1);
    assert.strictEqual(current.requirements.wb02.officerTerms?.[0].id, 'term-step-2');
  });

  it('37. Scenario 6: calculateOfficerServiceMonths tính tổng thời gian công tác chính xác, hợp nhất các khoảng thời gian chồng lấn', () => {
    // 2 khoảng chồng lấn: 09/2023 - 06/2024 (10 tháng) và 01/2024 - 12/2024 (12 tháng)
    // Hợp nhất: 09/2023 -> 12/2024 = 16 tháng (thay vì 22 tháng nếu cộng dồn)
    const overlappingTerms: WhiteBirdOfficerTerm[] = [
      {
        id: 'term-overlap-1',
        position: 'Chi hội trưởng',
        unit: 'Chi hội',
        unitType: 'WITH_HOI',
        startMonthYear: '09/2023',
        endMonthYear: '06/2024',
        isCurrent: false,
      },
      {
        id: 'term-overlap-2',
        position: 'Ủy viên BCH Hội Sinh viên Trường',
        unit: 'Hội Sinh viên Trường',
        unitType: 'WITH_HOI',
        startMonthYear: '01/2024',
        endMonthYear: '12/2024',
        isCurrent: false,
      },
    ];

    const result = calculateOfficerServiceMonths(overlappingTerms);
    assert.strictEqual(result.totalMonths, 16, 'Tổng tháng sau khi hợp nhất phải là 16 tháng');
    assert.strictEqual(result.mergedIntervalsCount, 1, 'Hệ thống nhận diện hợp nhất thành 1 khoảng');

    // 2 khoảng cách biệt rời nhau: 09/2022 - 06/2023 (10 tháng) và 09/2024 - 06/2025 (10 tháng) = 20 tháng
    const disjointTerms: WhiteBirdOfficerTerm[] = [
      {
        id: 'term-disjoint-1',
        position: 'Bí thư Chi đoàn',
        unit: 'Chi đoàn',
        unitType: 'WITHOUT_HOI',
        startMonthYear: '09/2022',
        endMonthYear: '06/2023',
        isCurrent: false,
      },
      {
        id: 'term-disjoint-2',
        position: 'Phó Bí thư Đoàn trường',
        unit: 'Đoàn trường',
        unitType: 'WITHOUT_HOI',
        startMonthYear: '09/2024',
        endMonthYear: '06/2025',
        isCurrent: false,
      },
    ];
    const disjointResult = calculateOfficerServiceMonths(disjointTerms);
    assert.strictEqual(disjointResult.totalMonths, 20);
    assert.strictEqual(disjointResult.mergedIntervalsCount, 2, '2 khoảng rời nhau không bị gộp');
  });

  it('38. Scenario 7: checkConsecutiveAnnualAchievements kiểm tra tính liên tục của các năm học kê khai (liên tiếp vs không liên tiếp)', () => {
    // 2 năm liên tiếp: 2023–2024 và 2024–2025
    const consecutiveAchs: WhiteBirdAnnualAchievement[] = [
      {
        id: 'ach-1',
        academicYear: '2023–2024',
        roleOrPosition: 'Chi hội trưởng',
        achievementSummary: 'Hoàn thành xuất sắc nhiệm vụ công tác Hội',
        awardLevel: 'TRUONG',
      },
      {
        id: 'ach-2',
        academicYear: '2024–2025',
        roleOrPosition: 'Ủy viên BCH HSV Trường',
        achievementSummary: 'Giấy khen Hội Sinh viên trường',
        awardLevel: 'TRUONG',
      },
    ];
    const consecutiveCheck = checkConsecutiveAnnualAchievements(consecutiveAchs);
    assert.strictEqual(consecutiveCheck.hasTwoConsecutiveYears, true, 'Phải đạt tiêu chuẩn 2 năm liên tiếp');
    assert.strictEqual(consecutiveCheck.consecutiveYears?.[0], '2023–2024');
    assert.strictEqual(consecutiveCheck.consecutiveYears?.[1], '2024–2025');

    // Không liên tiếp: 2022–2023 và 2024–2025 (cách năm 2023–2024)
    const nonConsecutiveAchs: WhiteBirdAnnualAchievement[] = [
      {
        id: 'ach-3',
        academicYear: '2022–2023',
        roleOrPosition: 'Chi hội trưởng',
        achievementSummary: 'Giấy khen Đoàn trường',
        awardLevel: 'TRUONG',
      },
      {
        id: 'ach-4',
        academicYear: '2024–2025',
        roleOrPosition: 'Chi hội trưởng',
        achievementSummary: 'Giấy khen Hội Sinh viên',
        awardLevel: 'TRUONG',
      },
    ];
    const nonConsecutiveCheck = checkConsecutiveAnnualAchievements(nonConsecutiveAchs);
    assert.strictEqual(nonConsecutiveCheck.hasTwoConsecutiveYears, false, 'Không liên tiếp phải trả về false');
    assert.ok(
      nonConsecutiveCheck.explanation.includes('chưa đảm bảo tính liên tục') ||
      nonConsecutiveCheck.explanation.includes('liền kề'),
      'Phải có cảnh báo giải thích'
    );
  });

  it('39. Scenario 8: Bổ sung hoặc bỏ trống các thông tin tham khảo không bắt buộc (academicAndPriority) → đều hợp lệ và cho phép nộp', () => {
    hydrateWhiteBirdStore();
    const app = createTestApplication('TRUYEN_LUA', 'INDIVIDUAL');

    // Điền đầy đủ WB01, WB02 bắt buộc và WB03
    updateWhiteBirdWB01(app.id, {
      nominatingUnitType: 'BTK_HSV_TRUONG',
      nominatingUnitName: 'BCH HSV Bách khoa',
      nominatorSignerName: 'Phan Văn Hiếu',
      endorsementSummary: 'Giới thiệu đồng chí cán bộ Đoàn - Hội xuất sắc.',
    });
    addWhiteBirdEvidence(app.id, 'WB01', mockEv('wb01-sc8', 'wb01.pdf'));

    updateWhiteBirdWB02(app.id, {
      officerTerms: [
        {
          id: 'term-sc8',
          position: 'Ủy viên BCH Hội Sinh viên Trường',
          unit: 'Hội Sinh viên',
          unitType: 'WITH_HOI',
          startMonthYear: '09/2023',
          endMonthYear: '06/2025',
          isCurrent: false,
        },
      ],
      commitmentConfirmed: true,
      academicAndPriority: undefined, // Bỏ trống hoàn toàn thông tin tham khảo
    });
    addWhiteBirdEvidence(app.id, 'WB02', mockEv('wb02-sc8', 'wb02.pdf'));

    updateWhiteBirdWB03(app.id, {
      awardOrRecognitionSummary: 'Minh chứng công tác 2 năm',
    });
    addWhiteBirdEvidence(app.id, 'WB03', mockEv('wb03-sc8', 'wb03.pdf'));

    // Bỏ trống academicAndPriority -> Vẫn canSubmit = true
    let readyApp = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    let readiness = validateWhiteBirdReadiness(readyApp);
    assert.strictEqual(readiness.canSubmit, true, 'Bỏ trống academicAndPriority vẫn cho phép nộp');

    // Bổ sung đầy đủ academicAndPriority -> Vẫn canSubmit = true
    updateWhiteBirdWB02(app.id, {
      academicAndPriority: {
        gpaText: '3.75 / 4.0',
        trainingScoreText: '95 / 100',
        sv5tRecognitions: 'Sinh viên 5 tốt cấp Trường và cấp Đại học Đà Nẵng',
        volunteerActivities: 'Chiến dịch Mùa hè xanh 2024',
        scientificResearch: 'Giải Nhì NCKH Sinh viên cấp Trường',
        otherAwards: 'Thanh niên tiên tiến làm theo lời Bác',
      },
    });

    readyApp = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    readiness = validateWhiteBirdReadiness(readyApp);
    assert.strictEqual(readiness.canSubmit, true, 'Bổ sung academicAndPriority vẫn nộp hợp lệ');
    assert.strictEqual(readyApp.requirements.wb02.academicAndPriority?.gpaText, '3.75 / 4.0');
  });

  it('40. Scenario 9: Tải nhiều tệp minh chứng WB03, phân loại thẻ → synthesizeTruyenLuaWb03Summary tự động tổng hợp danh mục', () => {
    hydrateWhiteBirdStore();
    const app = createTestApplication('TRUYEN_LUA', 'INDIVIDUAL');

    const file1 = mockEv('f-tl-1', 'Quyet_dinh_chi_hoi_truong.pdf');
    const file2 = mockEv('f-tl-2', 'Giay_khen_Hoi_SV_truong.pdf');
    const file3 = mockEv('f-tl-3', 'Chung_nhan_NCKH.pdf');

    addWhiteBirdEvidence(app.id, 'WB03', file1);
    addWhiteBirdEvidence(app.id, 'WB03', file2);
    addWhiteBirdEvidence(app.id, 'WB03', file3);

    updateWhiteBirdEvidenceMetadata(app.id, 'WB03', file1.id, {
      evidenceCategory: 'CHUC_VU',
      documentReference: 'QĐ 05/QĐ-HSV',
      academicYear: '2023–2024',
    });
    updateWhiteBirdEvidenceMetadata(app.id, 'WB03', file2.id, {
      evidenceCategory: 'THANH_TICH_2_NAM',
      documentReference: 'Giấy khen số 42/GK-HSV',
      academicYear: '2024–2025',
    });
    updateWhiteBirdEvidenceMetadata(app.id, 'WB03', file3.id, {
      evidenceCategory: 'UU_TIEN',
      documentReference: 'CN-NCKH-2024',
      academicYear: '2023–2024',
    });

    const updated = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    const wb03Files = updated.requirements.wb03.evidenceFiles;
    const summary = synthesizeTruyenLuaWb03Summary(wb03Files);

    assert.ok(summary.includes('chức vụ') || summary.includes('CHUC_VU'), 'Phải có nhóm Chức vụ');
    assert.ok(summary.includes('QĐ 05/QĐ-HSV'), 'Phải chứa số hiệu quyết định');
    assert.ok(summary.includes('Giấy khen số 42/GK-HSV'), 'Phải chứa số hiệu giấy khen');
    assert.ok(summary.includes('ưu tiên') || summary.includes('UU_TIEN'), 'Phải có nhóm Ưu tiên');
  });

  it('41. Scenario 10: Đóng trang, tải lại (F5 / hydrateWhiteBirdStore) → toàn bộ dữ liệu Truyền lửa được lưu giữ nguyên vẹn', async () => {
    hydrateWhiteBirdStore();
    const app = createTestApplication('TRUYEN_LUA', 'INDIVIDUAL');

    updateWhiteBirdWB02(app.id, {
      nomineeYearOfStudy: 'Năm thứ tư',
      nomineePoliticalStatus: 'DANG_VIEN',
      nomineeCurrentRole: 'Ủy viên Ban Thường vụ Đoàn trường',
      officerTerms: [
        {
          id: 'term-f5-1',
          position: 'Ủy viên BTV Đoàn trường',
          unit: 'Đoàn Trường ĐH Bách khoa',
          unitType: 'WITHOUT_HOI',
          startMonthYear: '10/2023',
          endMonthYear: 'Hiện nay',
          isCurrent: true,
        },
      ],
      annualAchievements: [
        {
          id: 'ach-f5-1',
          academicYear: '2023–2024',
          roleOrPosition: 'Ủy viên BTV Đoàn trường',
          achievementSummary: 'Được tặng Bằng khen Thành Đoàn Đà Nẵng',
          awardLevel: 'THANH_PHO',
          documentReference: 'Bằng khen số 102/BK-TĐ',
        },
      ],
      academicAndPriority: {
        gpaText: '3.82',
        trainingScoreText: '98',
        sv5tRecognitions: 'Sinh viên 5 tốt cấp Trung ương',
      },
      commitmentConfirmed: true,
    });

    const f5File = mockEv('f-f5-1', 'Bang_khen_Thanh_doan.pdf');
    addWhiteBirdEvidence(app.id, 'WB03', f5File);
    updateWhiteBirdEvidenceMetadata(app.id, 'WB03', f5File.id, {
      evidenceCategory: 'THANH_TICH_2_NAM',
      documentReference: '102/BK-TĐ',
      academicYear: '2023–2024',
    });

    // Giả lập đóng trang, mở lại (F5 / rehydrate)
    const rehydratedApps = await hydrateWhiteBirdStore();
    const reloaded = rehydratedApps.find((a) => a.id === app.id)!;

    assert.ok(reloaded, 'Hồ sơ phải tồn tại sau khi rehydrate');
    assert.strictEqual(reloaded.requirements.wb02.nomineeYearOfStudy, 'Năm thứ tư');
    assert.strictEqual(reloaded.requirements.wb02.nomineePoliticalStatus, 'DANG_VIEN');
    assert.strictEqual(reloaded.requirements.wb02.nomineeCurrentRole, 'Ủy viên Ban Thường vụ Đoàn trường');
    assert.strictEqual(reloaded.requirements.wb02.officerTerms?.[0].position, 'Ủy viên BTV Đoàn trường');
    assert.strictEqual(reloaded.requirements.wb02.annualAchievements?.[0].documentReference, 'Bằng khen số 102/BK-TĐ');
    assert.strictEqual(reloaded.requirements.wb02.academicAndPriority?.sv5tRecognitions, 'Sinh viên 5 tốt cấp Trung ương');
    assert.strictEqual(reloaded.requirements.wb03.evidenceFiles[0].evidenceCategory, 'THANH_TICH_2_NAM');
  });

  it('42. Scenario 11: Modal kiểm tra trước nộp phản ánh chính xác điều kiện nộp (khi còn thiếu vs khi đã hoàn tất)', () => {
    hydrateWhiteBirdStore();
    const app = createTestApplication('TRUYEN_LUA', 'INDIVIDUAL');

    // 1. Khi còn thiếu: WB01 chưa có, WB02 thiếu cam kết, WB03 trống
    let current = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    let readiness = validateWhiteBirdReadiness(current);
    assert.strictEqual(readiness.canSubmit, false);
    assert.strictEqual(readiness.wb01Ready, false);
    assert.strictEqual(readiness.wb02Ready, false);
    assert.strictEqual(readiness.wb03Ready, false);
    assert.ok(readiness.missingReasons.length >= 3);

    // 2. Điền đủ WB01, WB02, WB03
    updateWhiteBirdWB01(app.id, {
      nominatingUnitType: 'BTK_HSV_TRUONG',
      nominatingUnitName: 'BCH HSV Bách khoa',
      nominatorSignerName: 'Phan Văn Hiếu',
      endorsementSummary: 'Hồ sơ đủ điều kiện nộp.',
    });
    addWhiteBirdEvidence(app.id, 'WB01', mockEv('wb01-sc11', 'wb01.pdf'));

    updateWhiteBirdWB02(app.id, {
      officerTerms: [
        {
          id: 'term-sc11',
          position: 'Ủy viên BCH Hội Sinh viên Trường',
          unit: 'Hội Sinh viên',
          unitType: 'WITH_HOI',
          startMonthYear: '09/2023',
          endMonthYear: '06/2025',
          isCurrent: false,
        },
      ],
      commitmentConfirmed: true,
    });
    addWhiteBirdEvidence(app.id, 'WB02', mockEv('wb02-sc11', 'wb02.pdf'));

    updateWhiteBirdWB03(app.id, {
      awardOrRecognitionSummary: 'Minh chứng đầy đủ',
    });
    addWhiteBirdEvidence(app.id, 'WB03', mockEv('wb03-sc11', 'wb03.pdf'));

    current = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    readiness = validateWhiteBirdReadiness(current);
    assert.strictEqual(readiness.canSubmit, true);
    assert.strictEqual(readiness.readyCount, 3);
    assert.strictEqual(readiness.missingReasons.length, 0);
  });

  it('43. Scenario 12: Xác nhận nộp hồ sơ Truyền lửa → tự động tổng hợp danh mục WB03 nếu còn trống, chuyển sang sơ tuyển cấp đơn vị', () => {
    hydrateWhiteBirdStore();
    const app = createTestApplication('TRUYEN_LUA', 'INDIVIDUAL');

    updateWhiteBirdWB01(app.id, {
      nominatingUnitType: 'BTK_HSV_TRUONG',
      nominatingUnitName: 'BCH HSV Bách khoa',
      nominatorSignerName: 'Phan Văn Hiếu',
      endorsementSummary: 'Đề cử xuất sắc.',
    });
    addWhiteBirdEvidence(app.id, 'WB01', mockEv('wb01-sc12', 'wb01.pdf'));

    updateWhiteBirdWB02(app.id, {
      officerTerms: [
        {
          id: 'term-sc12',
          position: 'Chi hội trưởng',
          unit: 'Chi hội 22T_DT2',
          unitType: 'WITH_HOI',
          startMonthYear: '09/2023',
          endMonthYear: '06/2025',
          isCurrent: false,
        },
      ],
      commitmentConfirmed: true,
    });
    addWhiteBirdEvidence(app.id, 'WB02', mockEv('wb02-sc12', 'wb02.pdf'));

    // Thêm file WB03 nhưng để trống awardOrRecognitionSummary
    const file = mockEv('wb03-sc12-file', 'Quyet_dinh.pdf');
    addWhiteBirdEvidence(app.id, 'WB03', file);
    updateWhiteBirdEvidenceMetadata(app.id, 'WB03', file.id, {
      evidenceCategory: 'CHUC_VU',
      documentReference: 'QĐ 99/QĐ',
      academicYear: '2023–2024',
    });

    // Nộp hồ sơ
    const submitRes = submitWhiteBirdApplication(app.id);
    assert.strictEqual(submitRes.success, true, 'Nộp hồ sơ thành công');
    assert.strictEqual(submitRes.application?.status, 'school_review');
    assert.ok(submitRes.application?.submittedAt);

    // awardOrRecognitionSummary đã được tự động tổng hợp từ tệp
    assert.ok(
      submitRes.application?.requirements.wb03.awardOrRecognitionSummary?.includes('QĐ 99/QĐ'),
      'awardOrRecognitionSummary phải được tự động tổng hợp'
    );
  });

  it('44. Scenario 13: Thay đổi hồ sơ cá nhân sau khi nộp (status === school_review) → snapshot hồ sơ đã nộp không bị biến đổi', () => {
    hydrateWhiteBirdStore();
    const app = createTestApplication('TRUYEN_LUA', 'INDIVIDUAL');

    // Đồng bộ hồ sơ ban đầu
    const initialProfile: StudentProfileDto = {
      fullName: 'Võ Thị Mai Phương',
      studentCode: '102220555',
      gender: 'Nữ',
      dateOfBirth: '20/11/2004',
      ethnicity: 'Kinh',
      academicYearNumber: 3,
      educationLevel: 'Đại học chính quy',
      className: '22T_DT3',
      homeProvince: 'Quảng Nam',
      institutionId: 'DUT',
      unionPosition: 'Bí thư Chi đoàn',
      politicalStatus: 'Đoàn viên',
      phoneNumber: '0905555666',
      email: 'maiphuong@dut.udn.vn',
    };
    syncApplicationWithProfile(app.id, { ...initialProfile, unionPosition: 'Chưa giữ chức vụ' });
    syncApplicationWithProfile(app.id, initialProfile);

    // Điền hoàn chỉnh và nộp
    updateWhiteBirdWB01(app.id, {
      nominatingUnitType: 'BTK_HSV_TRUONG',
      nominatingUnitName: 'BCH HSV Bách khoa',
      nominatorSignerName: 'Phan Văn Hiếu',
      endorsementSummary: 'Hồ sơ đầy đủ.',
    });
    addWhiteBirdEvidence(app.id, 'WB01', mockEv('wb01-sc13', 'wb01.pdf'));

    updateWhiteBirdWB02(app.id, {
      officerTerms: [
        {
          id: 'term-sc13',
          position: 'Bí thư Chi đoàn',
          unit: 'Chi đoàn 22T_DT3',
          unitType: 'WITHOUT_HOI',
          startMonthYear: '09/2023',
          endMonthYear: '06/2025',
          isCurrent: false,
        },
      ],
      commitmentConfirmed: true,
    });
    addWhiteBirdEvidence(app.id, 'WB02', mockEv('wb02-sc13', 'wb02.pdf'));
    addWhiteBirdEvidence(app.id, 'WB03', mockEv('wb03-sc13', 'wb03.pdf'));

    const submitRes = submitWhiteBirdApplication(app.id);
    assert.strictEqual(submitRes.success, true);
    const submitted = submitRes.application;
    assert.strictEqual(submitted?.status, 'school_review');
    assert.ok(submitted?.schoolReview);
    const staffWb02 = normalizeWhiteBirdReview({ ...submitted, schoolReview: submitted.schoolReview })
      .criteria.find((criterion) => criterion.id === 'WB02');
    assert.strictEqual(staffWb02?.details?.find(({ label }) => label === 'Chức vụ hiện tại')?.value, initialProfile.unionPosition);

    // Sau khi nộp, người dùng đổi số điện thoại, tên, và chức vụ trong trang cá nhân
    const alteredProfile: StudentProfileDto = {
      ...initialProfile,
      fullName: 'Võ Thị Mai Phương (Đã sửa sau nộp)',
      phoneNumber: '0999999999',
      unionPosition: 'Chức vụ mới sau khi nộp',
      politicalStatus: 'Đảng viên',
    };

    // Gọi đồng bộ hồ sơ
    const resultAfterSync = syncApplicationWithProfile(app.id, alteredProfile);
    assert.ok(resultAfterSync);

    // Snapshot hồ sơ đã nộp KHÔNG bị biến đổi
    const storedApp = getAllWhiteBirdApplications().find((a) => a.id === app.id)!;
    assert.strictEqual(storedApp.nomineeName, 'Võ Thị Mai Phương');
    assert.strictEqual(storedApp.contactPhone, '0905555666');
    assert.strictEqual(storedApp.requirements.wb02.nomineePhone, '0905555666');
    assert.strictEqual(storedApp.requirements.wb02.nomineeCurrentRole, 'Bí thư Chi đoàn');
    assert.strictEqual(storedApp.requirements.wb02.nomineePoliticalStatus, 'DOAN_VIEN');
  });

  it('45. Scenario 14: Cán bộ yêu cầu bổ sung (supplement_requested) và sinh viên bổ sung gửi lại (supplement_returned)', () => {
    hydrateWhiteBirdStore();
    const app = createTestApplication('TRUYEN_LUA', 'INDIVIDUAL');

    // 1. Hồ sơ ban đầu đã nộp
    updateWhiteBirdWB01(app.id, {
      nominatingUnitType: 'BTK_HSV_TRUONG',
      nominatingUnitName: 'BCH HSV Bách khoa',
      nominatorSignerName: 'Phan Văn Hiếu',
      endorsementSummary: 'Hồ sơ đã nộp.',
    });
    addWhiteBirdEvidence(app.id, 'WB01', mockEv('wb01-sc14', 'wb01.pdf'));

    updateWhiteBirdWB02(app.id, {
      officerTerms: [
        {
          id: 'term-sc14',
          position: 'Ủy viên Ban Chấp hành Chi hội',
          unit: 'Chi hội 22T_DT1',
          unitType: 'WITH_HOI',
          startMonthYear: '09/2023',
          endMonthYear: '06/2025',
          isCurrent: false,
        },
      ],
      commitmentConfirmed: true,
    });
    addWhiteBirdEvidence(app.id, 'WB02', mockEv('wb02-sc14', 'wb02.pdf'));
    addWhiteBirdEvidence(app.id, 'WB03', mockEv('wb03-sc14', 'wb03.pdf'));

    const submitted = submitWhiteBirdApplication(app.id).application!;
    assert.ok(!getSubmittedWhiteBirdApplicationsForUdn().some((record) => record.id === app.id));
    assert.equal(requestWhiteBirdSupplementFromUdn(app.id, 'Yêu cầu cấp Thành phố', 'Cán bộ'), null);
    cacheWhiteBirdApplication({
      ...submitted,
      status: 'school_review',
      schoolReview: {
        ...submitted.schoolReview!,
        status: 'supplement_requested',
        supplement: { criteria: ['WB03'], note: 'Bổ sung hồ sơ WB03', requestedAt: new Date().toISOString() },
      },
    });
    assert.equal(addWhiteBirdEvidence(app.id, 'WB02', mockEv('wrong-scope', 'khong-yeu-cau.pdf')), null);
    addWhiteBirdEvidence(app.id, 'WB03', mockEv('additional-school-wb03', 'bo-sung-don-vi.pdf'));
    const schoolResponse = submitWhiteBirdApplication(app.id).application!;
    assert.equal(schoolResponse.status, 'school_review');
    assert.equal(schoolResponse.schoolReview?.status, 'supplement_returned');
    assert.ok(schoolResponse.schoolReview?.supplement?.respondedAt);

    // Cấp Thành phố có thể yêu cầu bổ sung sau khi nhận hồ sơ từ đợt chuyển của đơn vị.
    cacheWhiteBirdApplication({
      ...schoolResponse,
      status: 'submitted',
      schoolReview: { ...schoolResponse.schoolReview!, status: 'forwarded', forwardingBatchId: 'batch-91' },
    });
    const note = 'Đề nghị bổ sung Quyết định chuẩn y chức vụ Chi hội trưởng năm học 2023-2024';
    const supplementRequestedApp = requestWhiteBirdSupplementFromUdn(app.id, note, 'Cán bộ Nguyễn Văn Thẩm Định');
    assert.ok(supplementRequestedApp);
    assert.strictEqual(supplementRequestedApp.status, 'supplement_requested');
    assert.strictEqual(supplementRequestedApp.supplementRequestNote, note);
    assert.strictEqual(supplementRequestedApp.reviewedByOfficerName, 'Cán bộ Nguyễn Văn Thẩm Định');
    assert.ok(supplementRequestedApp.supplementRequestedAt);

    // 3. Sinh viên bổ sung tệp WB03
    const newEvidence = mockEv('wb03-sc14-bo-sung', 'Quyet_dinh_chuan_y_bo_sung.pdf');
    addWhiteBirdEvidence(app.id, 'WB03', newEvidence);
    updateWhiteBirdEvidenceMetadata(app.id, 'WB03', newEvidence.id, {
      evidenceCategory: 'CHUC_VU',
      documentReference: 'QĐ 78/QĐ-HSV',
      academicYear: '2023–2024',
    });

    // 4. Sinh viên gửi lại hồ sơ
    const resubmitRes = submitWhiteBirdApplication(app.id);
    assert.strictEqual(resubmitRes.success, true);
    assert.strictEqual(resubmitRes.application?.status, 'supplement_returned');
    assert.ok(resubmitRes.application?.supplementRespondedAt, 'supplementRespondedAt must be recorded');
  });

  it('46. Scenario 15: Regression test hai hạng mục Cánh chim ươm mầm (2/2) và Cánh chim sáng tạo (3/3)', () => {
    hydrateWhiteBirdStore();

    // 1. Cánh chim ươm mầm: 2/2 thành phần bắt buộc (WB01 + WB02), WB03 là tùy chọn
    const umApp = createTestApplication('UOM_MAM', 'COLLECTIVE');
    updateWhiteBirdWB01(umApp.id, {
      nominatingUnitType: 'BTK_HSV_TRUONG',
      nominatingUnitName: 'BCH HSV Sư Phạm',
      nominatorSignerName: 'Lê Văn A',
      endorsementSummary: 'Mô hình ươm mầm sinh viên nghiên cứu.',
    });
    addWhiteBirdEvidence(umApp.id, 'WB01', mockEv('um-sc15-wb01', 'wb01.pdf'));

    updateWhiteBirdWB02(umApp.id, {
      reportTitle: 'Mô hình Không gian Sáng tạo Sinh viên',
      solutionAndExecution: 'Tổ chức không gian maker space cho sinh viên',
      impactAndResults: 'Hỗ trợ 50 đề tài NCKH sinh viên',
      commitmentConfirmed: true,
    });
    addWhiteBirdEvidence(umApp.id, 'WB02', mockEv('um-sc15-wb02', 'wb02.pdf'));

    const umUpdated = getAllWhiteBirdApplications().find((a) => a.id === umApp.id)!;
    const umReadiness = validateWhiteBirdReadiness(umUpdated);
    assert.strictEqual(umReadiness.isWb03Optional, true);
    assert.strictEqual(umReadiness.totalRequired, 2);
    assert.strictEqual(umReadiness.readyCount, 2);
    assert.strictEqual(umReadiness.canSubmit, true, 'UOM_MAM có thể nộp chỉ với WB01 và WB02');

    // 2. Cánh chim sáng tạo: Bắt buộc 3/3 thành phần (WB01 + WB02 + WB03)
    const stApp = createTestApplication('SANG_TAO', 'INDIVIDUAL');
    updateWhiteBirdWB01(stApp.id, {
      nominatingUnitType: 'BTK_HSV_TRUONG',
      nominatingUnitName: 'BCH HSV Kinh Tế',
      nominatorSignerName: 'Trần Văn B',
      endorsementSummary: 'Dự án khởi nghiệp đổi mới sáng tạo.',
    });
    addWhiteBirdEvidence(stApp.id, 'WB01', mockEv('st-sc15-wb01', 'wb01.pdf'));

    updateWhiteBirdWB02(stApp.id, {
      reportTitle: 'Nền tảng Quản lý Tài chính Sinh viên',
      solutionAndExecution: 'Phát triển ứng dụng AI quản lý chi tiêu',
      impactAndResults: '10,000 người dùng hoạt động hàng tháng',
      commitmentConfirmed: true,
    });
    addWhiteBirdEvidence(stApp.id, 'WB02', mockEv('st-sc15-wb02', 'wb02.pdf'));

    // Sáng tạo thiếu WB03 -> Không thể nộp
    let stUpdated = getAllWhiteBirdApplications().find((a) => a.id === stApp.id)!;
    let stReadiness = validateWhiteBirdReadiness(stUpdated);
    assert.strictEqual(stReadiness.isWb03Optional, false);
    assert.strictEqual(stReadiness.totalRequired, 3);
    assert.strictEqual(stReadiness.readyCount, 2);
    assert.strictEqual(stReadiness.canSubmit, false, 'SANG_TAO không thể nộp nếu thiếu WB03');

    // Bổ sung WB03 cho Sáng tạo
    updateWhiteBirdWB03(stApp.id, {
      awardOrRecognitionSummary: 'Giải Nhì Khởi nghiệp Đổi mới Sáng tạo cấp Thành phố',
    });
    addWhiteBirdEvidence(stApp.id, 'WB03', mockEv('st-sc15-wb03', 'wb03.pdf'));

    stUpdated = getAllWhiteBirdApplications().find((a) => a.id === stApp.id)!;
    stReadiness = validateWhiteBirdReadiness(stUpdated);
    assert.strictEqual(stReadiness.readyCount, 3);
    assert.strictEqual(stReadiness.canSubmit, true, 'SANG_TAO nộp thành công với đủ 3/3 thành phần');
  });
});
